// compileGlob is a hand-written matcher. Compare it with a small reference written from the spec
// (GitLab CODEOWNERS pattern semantics as listed in src/codeowners.ts' header and the GitLab reference):
//  - leading `/` anchors at the root; otherwise the pattern may start at any path segment
//  - trailing `/` means "everything under the directory"; any pattern also matches the contents of a
//    directory it names
//  - `*` = any run without `/`, `?` = one char except `/`, `**/` = zero or more directories,
//    `**` (not followed by `/`) = any run, `/` included
// The reference is a memoized recursive matcher (exponential without the memo, so inputs stay small).
import { describe, expect, it } from "vitest";
import { compileGlob } from "../src/index.js";

type Tok = { t: "lit"; c: string } | { t: "star" } | { t: "any" } | { t: "dirs" } | { t: "one" };

function reference(pattern: string, path: string): boolean {
  let p = pattern;
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  const toks: Tok[] = [];
  for (let i = 0; i < p.length; i++) {
    if (p.startsWith("**/", i)) {
      toks.push({ t: "dirs" });
      i += 2;
    } else if (p.startsWith("**", i)) {
      toks.push({ t: "any" });
      i += 1;
    } else if (p[i] === "*") toks.push({ t: "star" });
    else if (p[i] === "?") toks.push({ t: "one" });
    else toks.push({ t: "lit", c: p.charAt(i) });
  }
  const memo = new Map<string, boolean>();
  const m = (ti: number, pi: number): boolean => {
    const key = `${ti},${pi}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let r: boolean;
    const tok = toks[ti];
    if (!tok) r = (pi === path.length && !dirOnly) || (pi < path.length && path[pi] === "/");
    else if (tok.t === "lit") r = path[pi] === tok.c && m(ti + 1, pi + 1);
    else if (tok.t === "one") r = pi < path.length && path[pi] !== "/" && m(ti + 1, pi + 1);
    else {
      r = false;
      for (let j = pi; j <= path.length && !r; j++) {
        const skipped = path.slice(pi, j);
        const ok =
          tok.t === "any" ||
          (tok.t === "star" && !skipped.includes("/")) ||
          (tok.t === "dirs" && (skipped === "" || skipped.endsWith("/")));
        if (ok) r = m(ti + 1, j);
      }
    }
    memo.set(key, r);
    return r;
  };
  const starts = [0];
  if (!anchored) for (let i = 0; i < path.length; i++) if (path[i] === "/") starts.push(i + 1);
  return starts.some((s) => m(0, s));
}

// Seeded PRNG so failures reproduce (deterministic test).
function rng(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 2 ** 32;
  };
}

describe("compileGlob agrees with a spec reference matcher", () => {
  it("sanity: the reference implements the spec examples", () => {
    expect(reference("/doc/*.md", "doc/a.md")).toBe(true);
    expect(reference("/doc/*.md", "doc/x/a.md")).toBe(false);
    expect(reference("/doc/**/*.md", "doc/x/y/a.md")).toBe(true);
    expect(reference("README.md", "a/b/README.md")).toBe(true);
    expect(reference("/README.md", "a/README.md")).toBe(false);
    expect(reference("/doc/", "doc")).toBe(false);
    expect(reference("/doc", "doc/x")).toBe(true);
    expect(reference("a?c", "abc")).toBe(true);
    expect(reference("a?c", "a/c")).toBe(false);
  });

  it("`?` matches exactly one character other than `/`", () => {
    const g = compileGlob("/lib/v?.rb");
    expect(g("lib/v1.rb")).toBe(true);
    expect(g("lib/v.rb")).toBe(false);
    expect(g("lib/v12.rb")).toBe(false);
    expect(compileGlob("/a?b")("a/b")).toBe(false);
  });

  it("matches the reference on 20,000 seeded random pattern/path pairs", () => {
    const rand = rng(20261203);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const patParts = ["a", "b", "/", "*", "**", "**/", "?", "."] as const;
    const pathParts = ["a", "b", "/", "."] as const;
    const mismatches: string[] = [];
    for (let n = 0; n < 20_000; n++) {
      let pattern = "";
      const plen = 1 + Math.floor(rand() * 6);
      for (let i = 0; i < plen; i++) pattern += pick(patParts);
      if (rand() < 0.4) pattern = "/" + pattern;
      if (rand() < 0.2) pattern += "/";
      let path = "";
      const len = 1 + Math.floor(rand() * 8);
      for (let i = 0; i < len; i++) path += pick(pathParts);
      path = path.replace(/^\/+/, ""); // matchPath strips leading slashes before matching
      if (path === "") path = "a";
      const want = reference(pattern, path);
      const got = compileGlob(pattern)(path);
      if (got !== want && mismatches.length < 10)
        mismatches.push(
          `${JSON.stringify(pattern)} vs ${JSON.stringify(path)}: got ${String(got)}, want ${String(want)}`,
        );
    }
    expect(mismatches).toEqual([]);
  });
});
