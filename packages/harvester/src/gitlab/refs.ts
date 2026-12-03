import type { SourceDocument } from "@kenrule/shared";

type Refs = SourceDocument["refs"];

const PROJ = String.raw`[\w.-]+(?:/[\w.-]+)+`;
const FILE_EXT = String.raw`(?:rb|rake|erb|haml|ts|tsx|js|vue|go|py|rs|java|yml|yaml|json|graphql|sql|sh|md|proto)`;

/**
 * Extracts explicit references from untrusted text. Pure: no fetching.
 * Relative references (`!12`, `#34`, `&5`) resolve against `project`.
 *  - prs:     "group/project!123"
 *  - tickets: "group/project#123" (issues, incidents, work items), "group&123" (epics)
 *  - commits: "group/project@<sha>" from commit URLs, "<sha>" for bare 40-char SHAs
 *  - files:   "group/project:path/to/file.rb" from blob URLs, "path/to/file.rb" from plain text
 */
export function extractRefs(text: string, project: string): Refs {
  const prs = new Set<string>();
  const tickets = new Set<string>();
  const commits = new Set<string>();
  const files = new Set<string>();

  const urlRe = new RegExp(
    String.raw`https://gitlab\.com/(${PROJ})/-/(merge_requests|issues|work_items|incidents|commit|blob|epics)/([^\s)\]>"'#?]+)`,
    "g",
  );
  for (const m of text.matchAll(urlRe)) {
    const [, proj = "", kind = "", rest = ""] = m;
    if (kind === "merge_requests") {
      const n = /^\d+/.exec(rest)?.[0];
      if (n) prs.add(`${proj}!${n}`);
    } else if (kind === "commit") {
      const sha = /^[0-9a-f]{7,40}\b/.exec(rest)?.[0];
      if (sha) commits.add(`${proj}@${sha}`);
    } else if (kind === "blob") {
      const path = safeRepoPath(rest.split("/").slice(1).join("/"));
      if (path) files.add(`${proj}:${path}`);
    } else if (kind === "epics") {
      const n = /^\d+/.exec(rest)?.[0];
      if (n) tickets.add(`${proj}&${n}`);
    } else {
      const n = /^\d+/.exec(rest)?.[0];
      if (n) tickets.add(`${proj}#${n}`);
    }
  }

  // Strip URLs so their parts aren't matched again as short refs.
  const plain = text.replace(/https?:\/\/\S+/g, " ");

  for (const m of plain.matchAll(new RegExp(String.raw`(?<![\w/!])(${PROJ})?([!#&])(\d+)\b`, "g"))) {
    const [, proj, sigil, n] = m;
    const p = proj ?? project;
    if (sigil === "!") prs.add(`${p}!${n}`);
    else if (sigil === "#") tickets.add(`${p}#${n}`);
    else if (proj) tickets.add(`${p}&${n}`); // epics only when the group is explicit
  }

  for (const m of plain.matchAll(/(?<![\w/])[0-9a-f]{40}(?![\w])/g)) commits.add(m[0]);

  const fileRe = new RegExp(
    String.raw`(?<![\w/.:-])((?:[\w.-]+/)+[\w.-]+\.${FILE_EXT})(?::\d+)?(?![\w/])`,
    "g",
  );
  for (const m of plain.matchAll(fileRe)) {
    const path = m[1] ? safeRepoPath(m[1]) : null;
    if (path) files.add(path);
  }

  return {
    commits: [...commits].sort(),
    prs: [...prs].sort(),
    tickets: [...tickets].sort(),
    files: [...files].sort(),
  };
}

/**
 * Decodes a path taken from untrusted text and returns it only if it is a plain
 * repo-relative path: no traversal, no absolute path, no control characters.
 * Malformed percent-encoding yields null instead of throwing.
 */
export function safeRepoPath(raw: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (path === "" || path.startsWith("/") || /[\\\x00-\x1f]/.test(path)) return null;
  if (path.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  return path;
}
