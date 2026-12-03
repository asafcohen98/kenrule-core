// Real-world check against the recorded public CODEOWNERS of gitlab-org/gitlab (see fixtures/README.md).
// The file is read from disk; nothing is fetched.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { matchPath, parseCodeowners, type SectionMatch } from "../src/index.js";
import { shape } from "./helpers.js";

const text = readFileSync(new URL("./fixtures/gitlab-CODEOWNERS", import.meta.url), "utf8");
const co = parseCodeowners(text);
const sectionsFor = (path: string): string[] => matchPath(co, path).map((m) => m.section);
const inSection = (path: string, section: string): SectionMatch | undefined =>
  matchPath(co, path).find((m) => m.section === section);

describe("gitlab-org/gitlab CODEOWNERS (recorded 2026-12-03)", () => {
  it("parses every section header once, with merged duplicates", () => {
    const names = co.sections.map((s) => s.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    expect(co.sections.find((s) => s.name === "Merge Requests frontend")?.optional).toBe(true);
    expect(co.sections.find((s) => s.name === "Merge Requests backend")?.optional).toBe(false);
  });

  it("app/models/merge_request.rb is owned by Merge Requests backend via its own line and the section default", () => {
    expect(inSection("app/models/merge_request.rb", "Merge Requests backend")).toEqual({
      section: "Merge Requests backend",
      owners: ["@code-review-be/engineers"],
      pattern: "/app/models/merge_request.rb",
      line: 806,
    });
  });

  it("an entry with explicit owners overrides the section default", () => {
    expect(
      inSection("app/services/merge_requests/create_ref_service.rb", "Merge Requests backend")
        ?.owners,
    ).toEqual(["@code-review-be/engineers", "@gitlab-org/maintainers/cicd-verify"]);
  });

  it("app/models/protected_branch.rb is in Source Code Backend", () => {
    expect(sectionsFor("app/models/protected_branch.rb")).toContain("Source Code Backend");
    expect(inSection("app/models/protected_branch.rb", "Source Code Backend")?.line).toBe(2623);
  });

  it("app/policies/project_policy.rb is in Authorization (directory entry)", () => {
    expect(inSection("app/policies/project_policy.rb", "Authorization")).toMatchObject({
      pattern: "/app/policies/",
      owners: ["@gitlab-org/software-supply-chain-security/authorization/approvers"],
    });
  });

  it("an excluded path is not in Merge Requests backend, while its siblings are", () => {
    expect(sectionsFor("app/workers/merge_requests/create_pipeline_worker.rb")).not.toContain(
      "Merge Requests backend",
    );
    expect(sectionsFor("/app/workers/merge_requests/create_pipeline_worker.rb")).not.toContain(
      "Merge Requests backend",
    );
    expect(sectionsFor("app/workers/merge_requests/resolve_todos_worker.rb")).toContain(
      "Merge Requests backend",
    );
    expect(sectionsFor("ee/app/workers/ee/merge_requests/create_pipeline_worker.rb")).not.toContain(
      "Merge Requests backend",
    );
    expect(
      sectionsFor("ee/app/workers/merge_requests/process_merge_audit_event_worker.rb"),
    ).not.toContain("Merge Requests backend");
  });

  it("spec/models/merge_request_spec.rb is not in Merge Requests backend", () => {
    expect(sectionsFor("spec/models/merge_request_spec.rb")).not.toContain(
      "Merge Requests backend",
    );
  });

  it("escaped spaces in a real pattern", () => {
    expect(
      matchPath(co, ".gitlab/merge_request_templates/Security Fix.md").map((m) => m.owners),
    ).toContainEqual(["@gitlab-org/delivery"]);
  });

  it("is stable across repeated parses", () => {
    const again = parseCodeowners(text);
    expect(shape(again)).toEqual(shape(co));
    for (const p of ["app/models/merge_request.rb", "app/policies/project_policy.rb", "doc/index.md", "nope/x"])
      expect(matchPath(again, p)).toEqual(matchPath(co, p));
  });
});
