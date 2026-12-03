/**
 * GitLab CODEOWNERS parsing and matching. Pure and deterministic.
 * Semantics follow https://docs.gitlab.com/user/project/codeowners/reference/ :
 *  - Sections: `[Name]`, `^[Name]` (optional), `[Name][2]` (approvals), then default owners.
 *    Sections with the same name (case-insensitive) are merged.
 *  - A pattern that doesn't start with `/` matches at any depth (`README.md` == `/**\/README.md`).
 *  - A pattern ending in `/` matches everything under that directory; a pattern naming a
 *    directory also matches its contents.
 *  - Within a section, the last matching entry wins. `!pattern` excludes a path from a section,
 *    whatever its position.
 *  - Matching is linear in pattern × path length (no regex backtracking), so a hostile
 *    CODEOWNERS line cannot stall the router.
 */

export interface CodeownersEntry {
  pattern: string;
  owners: string[];
  exclude: boolean;
  line: number;
  /** Default owners of the header this entry sits under (sections may be split and merged). */
  sectionOwners: string[];
  matches: (path: string) => boolean;
}

export interface CodeownersSection {
  /** As written in the first header for this section. */
  name: string;
  optional: boolean;
  defaultOwners: string[];
  entries: CodeownersEntry[];
}

export interface Codeowners {
  /** Entries before the first section header live in a section with name "". */
  sections: CodeownersSection[];
}

export interface SectionMatch {
  section: string;
  owners: string[];
  pattern: string;
  line: number;
}

const HEADER = /^(\^)?\[([^\]]+)\](?:\[\d+\])?\s*(.*)$/;

export function parseCodeowners(text: string): Codeowners {
  const byKey = new Map<string, CodeownersSection>();
  const order: CodeownersSection[] = [];
  const sectionFor = (name: string, optional: boolean, owners: string[]): CodeownersSection => {
    const key = name.trim().toLowerCase();
    let s = byKey.get(key);
    if (!s) {
      s = { name: name.trim(), optional, defaultOwners: [...owners], entries: [] };
      byKey.set(key, s);
      order.push(s);
    } else if (s.defaultOwners.length === 0) {
      s.defaultOwners = [...owners];
    }
    return s;
  };

  let current = sectionFor("", false, []);
  let headerOwners: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const header = HEADER.exec(line);
    if (header) {
      headerOwners = splitOwners(header[3] ?? "");
      current = sectionFor(header[2] ?? "", header[1] === "^", headerOwners);
      return;
    }
    const { pattern, rest } = splitPattern(line);
    if (pattern === "") return;
    const exclude = pattern.startsWith("!");
    const p = exclude ? pattern.slice(1) : pattern;
    current.entries.push({
      pattern: p,
      owners: splitOwners(rest),
      exclude,
      line: i + 1,
      sectionOwners: [...headerOwners],
      matches: compileGlob(p),
    });
  });
  return { sections: order.filter((s) => s.entries.length > 0) };
}

/** Sections that own `path` (repo-relative, no leading slash), with their effective owners. */
export function matchPath(co: Codeowners, path: string): SectionMatch[] {
  const p = path.replace(/^\/+/, "");
  const out: SectionMatch[] = [];
  for (const s of co.sections) {
    let hit: CodeownersEntry | undefined;
    let excluded = false;
    for (const e of s.entries) {
      if (!e.matches(p)) continue;
      if (e.exclude) excluded = true;
      else hit = e;
    }
    if (!hit || excluded) continue;
    out.push({
      section: s.name,
      owners: [...(hit.owners.length > 0 ? hit.owners : hit.sectionOwners)],
      pattern: hit.pattern,
      line: hit.line,
    });
  }
  return out;
}

function splitOwners(s: string): string[] {
  return s.split(/\s+/).filter((o) => o.startsWith("@") || o.includes("@"));
}

/** Patterns may contain escaped spaces (`\ `) and escaped `#`. */
function splitPattern(line: string): { pattern: string; rest: string } {
  let i = 0;
  let pattern = "";
  while (i < line.length && !/\s/.test(line.charAt(i))) {
    if (line.charAt(i) === "\\" && i + 1 < line.length) {
      pattern += line.charAt(i + 1);
      i += 2;
    } else {
      pattern += line.charAt(i);
      i += 1;
    }
  }
  return { pattern, rest: line.slice(i) };
}

type Token =
  | { t: "lit"; c: string }
  | { t: "star" } // any run of characters except "/"
  | { t: "any" } // "**": any run of characters, "/" included
  | { t: "dirs" } // "**/": zero or more whole directories
  | { t: "one" }; // "?": one character except "/"

/**
 * Compiles a CODEOWNERS pattern into a matcher over repo-relative paths.
 * Runs in O(tokens × path length): each token maps the set of reachable path
 * positions to the next set, so there is no backtracking.
 */
export function compileGlob(pattern: string): (path: string) => boolean {
  let p = pattern;
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);

  const tokens: Token[] = [];
  for (let i = 0; i < p.length; i++) {
    const c = p.charAt(i);
    if (c === "*" && p.charAt(i + 1) === "*") {
      const slashAfter = p.charAt(i + 2) === "/";
      tokens.push(slashAfter ? { t: "dirs" } : { t: "any" });
      i += slashAfter ? 2 : 1;
    } else if (c === "*") {
      tokens.push({ t: "star" });
    } else if (c === "?") {
      tokens.push({ t: "one" });
    } else {
      tokens.push({ t: "lit", c });
    }
  }

  return (path: string): boolean => {
    const n = path.length;
    // Start positions: the root, or (unanchored) the start of any path segment.
    let reach: boolean[] = new Array<boolean>(n + 1).fill(false);
    reach[0] = true;
    if (!anchored) for (let i = 0; i < n; i++) if (path.charAt(i) === "/") reach[i + 1] = true;

    for (const tok of tokens) {
      const next: boolean[] = new Array<boolean>(n + 1).fill(false);
      let any = false;
      if (tok.t === "lit" || tok.t === "one") {
        for (let i = 0; i < n; i++) {
          if (!reach[i]) continue;
          const ch = path.charAt(i);
          if (tok.t === "lit" ? ch === tok.c : ch !== "/") next[i + 1] = any = true;
        }
      } else if (tok.t === "star") {
        let open = false; // inside a run reachable from an earlier position without crossing "/"
        for (let i = 0; i <= n; i++) {
          if (reach[i]) open = true;
          if (open) next[i] = any = true;
          if (path.charAt(i) === "/") open = false;
        }
      } else if (tok.t === "any") {
        let open = false;
        for (let i = 0; i <= n; i++) {
          if (reach[i]) open = true;
          if (open) next[i] = any = true;
        }
      } else {
        // "**/": stay, or advance to just after any later "/".
        let open = false;
        for (let i = 0; i <= n; i++) {
          if (reach[i]) {
            open = true;
            next[i] = any = true;
          }
          if (open && i > 0 && path.charAt(i - 1) === "/") next[i] = any = true;
        }
      }
      if (!any) return false;
      reach = next;
    }

    // End: the pattern consumed the whole path, or (directory semantics) stopped at a "/".
    for (let i = 0; i <= n; i++) {
      if (!reach[i]) continue;
      if (i === n && !dirOnly) return true;
      if (i < n && path.charAt(i) === "/") return true;
    }
    return false;
  };
}
