import { matchPath, type Codeowners } from "../../packages/router/dist/index.js";

export interface DomainMap {
  exclude: string[];
  aliases: Record<string, string>;
  fallback: Array<{ pattern: string; domain: string }>;
}

export interface FileDomain {
  path: string;
  domains: string[];
  source: "codeowners" | "fallback" | "none";
}

/** Files that describe or test behavior rather than implement it. Not used for domains. */
export function isProductionFile(path: string): boolean {
  return !(
    /^(ee\/|jh\/)?(spec|qa|test|features)\//.test(path) ||
    /^(doc|docs|changelogs|locale|danger|tooling|scripts|\.gitlab|\.github|rubocop)\//.test(path) ||
    /^(ee\/)?config\/feature_flags\//.test(path) ||
    /(^|\/)\.rubocop_todo\//.test(path) ||
    /\.(md|po|pot)$/.test(path) ||
    /_spec\.rb$|\.spec\.js$|\.test\.(js|ts)$/.test(path) ||
    /^\.rubocop/.test(path)
  );
}

export function isFeatureFlagFile(path: string): boolean {
  return /^(ee\/)?config\/feature_flags\//.test(path);
}

export function isDependencyFile(path: string): boolean {
  return /^(Gemfile(\.next)?(\.lock|\.checksum)?|package\.json|yarn\.lock|patches\/.*|vendor\/.*|GITALY_SERVER_VERSION|GITLAB_[A-Z_]+_VERSION|\.tool-versions|gems\/.*\.lock|gems\/.*\.gemspec)$/.test(
    path,
  );
}

export function normalizeSection(name: string): string {
  let n = name
    .toLowerCase()
    .trim()
    .replace(/^category:/, "");
  for (;;) {
    const next = n.replace(/\s+(backend|frontend|graphql|optional|definitions|be|fe)$/, "");
    if (next === n) break;
    n = next;
  }
  return n;
}

export function domainForSection(name: string, map: DomainMap): string | null {
  const n = normalizeSection(name);
  if (map.exclude.includes(n) || n === "") return null;
  return map.aliases[n] ?? n.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function classifyFile(path: string, co: Codeowners, map: DomainMap): FileDomain {
  const fromCo = [
    ...new Set(
      matchPath(co, path)
        .map((m) => domainForSection(m.section, map))
        .filter((d): d is string => d !== null),
    ),
  ].sort();
  if (fromCo.length > 0) return { path, domains: fromCo, source: "codeowners" };
  for (const f of map.fallback) {
    if (new RegExp(f.pattern).test(path)) return { path, domains: [f.domain], source: "fallback" };
  }
  return { path, domains: [], source: "none" };
}
