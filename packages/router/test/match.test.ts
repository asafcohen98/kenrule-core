// Matching rules from GitLab's CODEOWNERS reference: anchoring, directories, `*` vs `**`,
// last match wins within a section, exclusions, one result per owning section.
import { describe, expect, it } from "vitest";
import { compileGlob, matchPath, parseCodeowners } from "../src/index.js";

const owns = (text: string, path: string): boolean =>
  matchPath(parseCodeowners(text), path).length > 0;

describe("anchoring", () => {
  it("a pattern without a leading `/` matches at any depth", () => {
    const t = "README.md @docs\n";
    expect(owns(t, "README.md")).toBe(true);
    expect(owns(t, "doc/README.md")).toBe(true);
    expect(owns(t, "a/b/c/README.md")).toBe(true);
  });

  it("a pattern with a leading `/` matches only from the repository root", () => {
    const t = "/README.md @docs\n";
    expect(owns(t, "README.md")).toBe(true);
    expect(owns(t, "doc/README.md")).toBe(false);
  });

  it("does not match a name that only shares a prefix or suffix", () => {
    const t = "/app/models/merge_request.rb @mr\nREADME.md @docs\n";
    expect(owns(t, "app/models/merge_requests.rb")).toBe(false);
    expect(owns(t, "app/models/merge_request.rbx")).toBe(false);
    expect(owns(t, "xapp/models/merge_request.rb")).toBe(false);
    expect(owns(t, "OLD_README.md")).toBe(false);
  });

  it("paths are case-sensitive", () => {
    expect(owns("/app/models/user.rb @u\n", "App/Models/user.rb")).toBe(false);
  });
});

describe("directories", () => {
  it("a trailing `/` matches everything under the directory, at any depth", () => {
    const t = "/doc/ @docs\n";
    expect(owns(t, "doc/index.md")).toBe(true);
    expect(owns(t, "doc/api/v4/projects.md")).toBe(true);
    expect(owns(t, "doc")).toBe(false);
    expect(owns(t, "docs/index.md")).toBe(false);
    expect(owns(t, "ee/doc/index.md")).toBe(false);
  });

  it("an unanchored directory pattern matches that directory at any depth", () => {
    const t = "fixtures/ @qa\n";
    expect(owns(t, "fixtures/a.json")).toBe(true);
    expect(owns(t, "spec/fixtures/a/b.json")).toBe(true);
    expect(owns(t, "spec/fixtures.json")).toBe(false);
  });

  it("a pattern naming a directory without a trailing `/` also matches its contents", () => {
    const t = "/app/policies @authz\n";
    expect(owns(t, "app/policies/project_policy.rb")).toBe(true);
    expect(owns(t, "app/policies/ci/runner_policy.rb")).toBe(true);
    expect(owns(t, "app/policies_old/x.rb")).toBe(false);
  });
});

describe("wildcards", () => {
  it("`*` does not cross `/`", () => {
    const t = "/doc/*.md @docs\n";
    expect(owns(t, "doc/index.md")).toBe(true);
    expect(owns(t, "doc/api/index.md")).toBe(false);
    expect(owns(t, "doc/.md")).toBe(true);
  });

  it("`**` crosses `/`, including zero directories", () => {
    const t = "/doc/**/*.md @docs\n";
    expect(owns(t, "doc/index.md")).toBe(true);
    expect(owns(t, "doc/api/v4/index.md")).toBe(true);
    expect(owns(t, "doc/api/v4/index.png")).toBe(false);
    expect(owns(t, "ee/doc/index.md")).toBe(false);
  });

  it("`*` inside a segment, as in `/domains/*/app/policies/`", () => {
    const t = "/domains/*/app/policies/ @authz\n";
    expect(owns(t, "domains/ci/app/policies/p.rb")).toBe(true);
    expect(owns(t, "domains/ci/sub/app/policies/p.rb")).toBe(false);
  });

  it("`**` in the middle of an anchored pattern", () => {
    const t = "/app/**/authz/ @authz\n";
    expect(owns(t, "app/authz/a.rb")).toBe(true);
    expect(owns(t, "app/services/deep/authz/a.rb")).toBe(true);
    expect(owns(t, "lib/app/authz/a.rb")).toBe(false);
  });
});

describe("characters that are special in regex syntax are literal", () => {
  const cases: [pattern: string, hit: string, miss: string][] = [
    ["file(1).rb", "lib/file(1).rb", "lib/file1.rb"],
    ["a+b.rb", "a+b.rb", "aab.rb"],
    ["/v1.0/", "v1.0/x", "v100/x"],
    ["c$d^e.rb", "c$d^e.rb", "cd.rb"],
    ["x|y.rb", "x|y.rb", "x.rb"],
    ["{a,b}.rb", "{a,b}.rb", "a.rb"],
    ["dir\\name.rb", "dir\\name.rb", "dirname.rb"],
  ];
  it.each(cases)("%s", (pattern, hit, miss) => {
    const matches = compileGlob(pattern);
    expect(matches(hit)).toBe(true);
    expect(matches(miss)).toBe(false);
    // In CODEOWNERS text a backslash escapes the next character, so write it as `\\`.
    const line = `${pattern.replaceAll("\\", "\\\\")} @x\n`;
    expect(owns(line, hit)).toBe(true);
    expect(owns(line, miss)).toBe(false);
  });

  it("`.` in a pattern is not a wildcard", () => {
    expect(owns("/app/a.rb @x\n", "app/axrb")).toBe(false);
  });
});

describe("last matching entry within a section wins", () => {
  const text = [
    "[Backend] @be", // 1
    "*.rb", // 2
    "/app/services/merge_requests/ @mr", // 3
    "/app/services/merge_requests/create_ref_service.rb @mr @verify", // 4
  ].join("\n");
  const co = parseCodeowners(text);

  it("uses the later, more specific entry", () => {
    expect(matchPath(co, "app/services/merge_requests/create_ref_service.rb")).toEqual([
      {
        section: "Backend",
        owners: ["@mr", "@verify"],
        pattern: "/app/services/merge_requests/create_ref_service.rb",
        line: 4,
      },
    ]);
  });

  it("order decides, not specificity", () => {
    const reversed = parseCodeowners("/app/models/user.rb @user\n*.rb @ruby\n");
    expect(matchPath(reversed, "app/models/user.rb")).toEqual([
      { section: "", owners: ["@ruby"], pattern: "*.rb", line: 2 },
    ]);
  });

  it("falls back to earlier entries when later ones don't match", () => {
    expect(matchPath(co, "lib/x.rb")).toEqual([
      { section: "Backend", owners: ["@be"], pattern: "*.rb", line: 2 },
    ]);
  });
});

describe("sections are independent", () => {
  const text = [
    "[Backend] @be", // 1
    "*.rb", // 2
    "[Authorization] @authz", // 3
    "/app/policies/", // 4
    "[Docs] @docs", // 5
    "/doc/", // 6
  ].join("\n");
  const co = parseCodeowners(text);

  it("returns one result per section that owns the path, in file order", () => {
    expect(matchPath(co, "app/policies/project_policy.rb")).toEqual([
      { section: "Backend", owners: ["@be"], pattern: "*.rb", line: 2 },
      { section: "Authorization", owners: ["@authz"], pattern: "/app/policies/", line: 4 },
    ]);
  });

  it("an exclusion in one section does not affect another", () => {
    const t = ["[Ruby] @ruby", "*.rb", "!/config/example.rb", "[Config] @cfg", "/config/"].join(
      "\n",
    );
    expect(matchPath(parseCodeowners(t), "config/example.rb")).toEqual([
      { section: "Config", owners: ["@cfg"], pattern: "/config/", line: 5 },
    ]);
  });
});

describe("exclusions", () => {
  it("`!path` after a directory entry removes that path from the section", () => {
    const t = [
      "[MR] @mr",
      "/app/workers/merge_requests/",
      "!/app/workers/merge_requests/create_pipeline_worker.rb",
    ].join("\n");
    const co = parseCodeowners(t);
    expect(matchPath(co, "app/workers/merge_requests/create_pipeline_worker.rb")).toEqual([]);
    expect(matchPath(co, "app/workers/merge_requests/other_worker.rb")).toHaveLength(1);
  });

  it("`!dir/` excludes everything under the directory", () => {
    const t = ["[Ruby] @ruby", "*.rb", "!/vendor/"].join("\n");
    const co = parseCodeowners(t);
    expect(matchPath(co, "vendor/gems/a/b.rb")).toEqual([]);
    expect(matchPath(co, "lib/b.rb")).toHaveLength(1);
  });

  it("`!` with a glob", () => {
    const t = ["[Docs] @docs", "/doc/", "!/doc/**/*.png"].join("\n");
    const co = parseCodeowners(t);
    expect(matchPath(co, "doc/img/a/b.png")).toEqual([]);
    expect(matchPath(co, "doc/img/a/b.md")).toHaveLength(1);
  });

  // Was a pinned bug (exclusions took part in "last match wins"); fixed.
  it("an excluded path is not re-included by a later pattern in the same section", () => {
    const t = ["[Ruby] @ruby", "!/config/example.rb", "*.rb"].join("\n");
    expect(matchPath(parseCodeowners(t), "config/example.rb")).toEqual([]);
  });
});
