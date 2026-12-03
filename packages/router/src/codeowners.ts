/**
 * GitLab CODEOWNERS parsing and matching. Pure and deterministic.
 * Semantics follow https://docs.gitlab.com/user/project/codeowners/reference/ :
 *  - Sections: `[Name]`, `^[Name]` (optional), `[Name][2]` (approvals), then default owners.
 *    Sections with the same name (case-insensitive) are merged.
 *  - A pattern that doesn't start with `/` matches at any depth (`README.md` == `/**\/README.md`).
 *  - A pattern ending in `/` matches everything under that directory; a pattern naming a
 *    directory also matches its contents.
 *  - Within a section, the last matching entry wins. `!pattern` excludes a path from a section.
 */

export interface CodeownersEntry {
  pattern: string;
  owners: string[];
  exclude: boolean;
  line: number;
  regex: RegExp;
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
      s = { name: name.trim(), optional, defaultOwners: owners, entries: [] };
      byKey.set(key, s);
      order.push(s);
    } else if (s.defaultOwners.length === 0) {
      s.defaultOwners = owners;
    }
    return s;
  };

  let current = sectionFor("", false, []);
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const header = HEADER.exec(line);
    if (header) {
      current = sectionFor(header[2] ?? "", header[1] === "^", splitOwners(header[3] ?? ""));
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
      regex: globToRegex(p),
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
    for (const e of s.entries) if (e.regex.test(p)) hit = e;
    if (!hit || hit.exclude) continue;
    out.push({
      section: s.name,
      owners: hit.owners.length > 0 ? hit.owners : s.defaultOwners,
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
  while (i < line.length && !/\s/.test(line[i] ?? "")) {
    if (line[i] === "\\" && i + 1 < line.length) {
      pattern += line[i + 1];
      i += 2;
    } else {
      pattern += line[i];
      i += 1;
    }
  }
  return { pattern, rest: line.slice(i) };
}

/** Converts a CODEOWNERS pattern to an anchored regex over repo-relative paths. */
export function globToRegex(pattern: string): RegExp {
  let p = pattern;
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);

  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i] ?? "";
    if (c === "*") {
      if (p[i + 1] === "*") {
        const slashAfter = p[i + 2] === "/";
        re += slashAfter ? "(?:.*/)?" : ".*";
        i += slashAfter ? 2 : 1;
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const prefix = anchored ? "^" : "^(?:.*/)?";
  // A directory pattern (or any pattern naming a directory) also matches everything below it.
  const suffix = dirOnly ? "/.*$" : "(?:/.*)?$";
  return new RegExp(prefix + re + suffix);
}
