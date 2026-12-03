// Parsing rules from GitLab's CODEOWNERS reference:
// comments, sections `[Name]`, optional `^[Name]`, approvals `[Name][2]`, default owners on the header,
// same-name sections merged case-insensitively, `!pattern` exclusions, escaped spaces / `#`.
import { describe, expect, it } from "vitest";
import { matchPath, parseCodeowners } from "../src/index.js";
import { shape } from "./helpers.js";

const sectionNames = (text: string): string[] => parseCodeowners(text).sections.map((s) => s.name);

describe("comments and blank lines", () => {
  it("ignores `#` comment lines and blank lines", () => {
    const co = parseCodeowners(
      ["# a comment", "", "   ", "  # indented comment", "/docs/ @docs"].join("\n"),
    );
    const entries = co.sections.flatMap((s) => s.entries);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.pattern).toBe("/docs/");
    expect(entries[0]!.line).toBe(5);
  });

  it("a commented-out entry does not assign owners", () => {
    const co = parseCodeowners("# /app/ @nobody\n");
    expect(matchPath(co, "app/models/user.rb")).toEqual([]);
  });

  it("an escaped `\\#` starts a pattern, not a comment", () => {
    const co = parseCodeowners("\\#notes.md @notes\n");
    expect(matchPath(co, "#notes.md")).toEqual([
      { section: "", owners: ["@notes"], pattern: "#notes.md", line: 1 },
    ]);
  });

  it("accepts CRLF line endings with the same line numbers", () => {
    const lf = parseCodeowners("[A] @a\n/x/\n/y/ @y\n");
    const crlf = parseCodeowners("[A] @a\r\n/x/\r\n/y/ @y\r\n");
    expect(shape(crlf)).toEqual(shape(lf));
    expect(matchPath(crlf, "y/a")).toEqual(matchPath(lf, "y/a"));
  });
});

describe("entries before any section", () => {
  it("live in the unnamed section", () => {
    const co = parseCodeowners("/docs/ @docs\n[Backend] @be\n/app/\n");
    expect(sectionNames("/docs/ @docs\n[Backend] @be\n/app/\n")).toEqual(["", "Backend"]);
    expect(matchPath(co, "docs/a.md")).toEqual([
      { section: "", owners: ["@docs"], pattern: "/docs/", line: 1 },
    ]);
  });
});

describe("section headers", () => {
  it("parses `[Name]` with default owners and applies them to owner-less entries", () => {
    const co = parseCodeowners(
      "[Merge Requests backend] @code-review/be @alice\n/app/models/merge_request.rb\n",
    );
    expect(co.sections).toHaveLength(1);
    const s = co.sections[0]!;
    expect(s.name).toBe("Merge Requests backend");
    expect(s.optional).toBe(false);
    expect(s.defaultOwners).toEqual(["@code-review/be", "@alice"]);
    expect(matchPath(co, "app/models/merge_request.rb")[0]!.owners).toEqual([
      "@code-review/be",
      "@alice",
    ]);
  });

  it("explicit entry owners override the section's default owners", () => {
    const co = parseCodeowners("[Docs] @docs\n/doc/api/ @api-writers\n");
    expect(matchPath(co, "doc/api/x.md")[0]!.owners).toEqual(["@api-writers"]);
  });

  it("parses `^[Name]` as an optional section", () => {
    const co = parseCodeowners("^[Frontend] @fe\n*.vue\n");
    expect(co.sections[0]!.name).toBe("Frontend");
    expect(co.sections[0]!.optional).toBe(true);
  });

  it("parses `[Name][2]` approvals: the count is neither part of the name nor an owner", () => {
    const co = parseCodeowners("[Database][2] @db-maintainers\n/db/\n^[Docs][3] @tw\n/doc/\n");
    expect(co.sections.map((s) => [s.name, s.optional, s.defaultOwners])).toEqual([
      ["Database", false, ["@db-maintainers"]],
      ["Docs", true, ["@tw"]],
    ]);
    expect(matchPath(co, "db/schema.rb")).toEqual([
      { section: "Database", owners: ["@db-maintainers"], pattern: "/db/", line: 2 },
    ]);
  });

  it("accepts emails and nested groups as owners", () => {
    const co = parseCodeowners("/lib/ @group/sub/team user@example.com @@maintainer\n");
    expect(co.sections[0]!.entries[0]!.owners).toEqual([
      "@group/sub/team",
      "user@example.com",
      "@@maintainer",
    ]);
  });

  it("merges sections with the same name case-insensitively, keeping the first header's spelling", () => {
    const text = [
      "[Documentation] @docs", // 1
      "/doc/", // 2
      "[Database] @db", // 3
      "/db/", // 4
      "[DOCUMENTATION] @docs", // 5
      "README.md", // 6
    ].join("\n");
    const co = parseCodeowners(text);
    expect(co.sections.map((s) => s.name)).toEqual(["Documentation", "Database"]);
    expect(co.sections[0]!.entries.map((e) => e.line)).toEqual([2, 6]);
    expect(matchPath(co, "README.md")).toEqual([
      { section: "Documentation", owners: ["@docs"], pattern: "README.md", line: 6 },
    ]);
  });

  // Was a pinned bug (merged sections used the first header's defaults); fixed.
  it(
    "in merged sections, an owner-less entry takes the default owners of the header it sits under",
    () => {
      const text = ["[Docs] @docs-a", "/a/", "[docs] @docs-b", "/b/"].join("\n");
      const co = parseCodeowners(text);
      expect(matchPath(co, "a/x.md")[0]!.owners).toEqual(["@docs-a"]);
      expect(matchPath(co, "b/x.md")[0]!.owners).toEqual(["@docs-b"]);
      expect(co.sections).toHaveLength(1);
      expect(co.sections[0]!.entries.map((e) => e.sectionOwners)).toEqual([["@docs-a"], ["@docs-b"]]);
    },
  );
});

describe("exclusions", () => {
  it("parses `!pattern` as an exclusion with the `!` removed from the pattern", () => {
    const co = parseCodeowners("[Ruby] @ruby\n*.rb\n!/config/example.rb\n");
    const e = co.sections[0]!.entries[1]!;
    expect(e.exclude).toBe(true);
    expect(e.pattern).toBe("/config/example.rb");
  });
});

describe("escaped spaces", () => {
  it("keeps `\\ ` inside the pattern instead of splitting owners there", () => {
    const co = parseCodeowners("/.gitlab/merge_request_templates/Security\\ Fix.md @delivery\n");
    const e = co.sections[0]!.entries[0]!;
    expect(e.pattern).toBe("/.gitlab/merge_request_templates/Security Fix.md");
    expect(e.owners).toEqual(["@delivery"]);
    expect(matchPath(co, ".gitlab/merge_request_templates/Security Fix.md")[0]!.owners).toEqual([
      "@delivery",
    ]);
    expect(matchPath(co, ".gitlab/merge_request_templates/Security")).toEqual([]);
  });
});
