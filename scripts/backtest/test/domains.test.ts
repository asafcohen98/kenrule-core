import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseCodeowners } from "../../../packages/router/dist/index.js";
import {
  classifyFile,
  domainForSection,
  isDependencyFile,
  isFeatureFlagFile,
  isProductionFile,
  normalizeSection,
  type DomainMap,
} from "../domains.ts";

// The reviewed map the harvest uses; its comments are part of the contract.
const map = parse(
  readFileSync(new URL("../../../backtest/domain-map.yaml", import.meta.url), "utf8"),
) as DomainMap;

// Invented CODEOWNERS in the shape of GitLab's (sections, optional catch-all, exclusions).
const co = parseCodeowners(`
* @gitlab-org/maintainers/everyone

^[Backend] @gitlab-org/maintainers/rails-backend
*.rb

[Merge Requests] @gitlab-org/code-review-be
/app/models/merge_request.rb
/ee/app/policies/merge_request_policy.rb

[Authorization Backend] @gitlab-org/authorization
/app/policies/project_policy.rb
/ee/app/policies/merge_request_policy.rb

[Source Code Backend] @gitlab-org/source-code-be
/app/models/protected_branch.rb
/app/services/merge_requests/push_options_handler_service.rb

[Database] @gitlab-org/database-reviewers
/app/models/protected_branch.rb

[Pipeline Authoring] @gitlab-org/pipeline-authoring
/app/models/ci/pipeline_schedule.rb
`);

describe("normalizeSection", () => {
  it.each([
    ["Merge Requests", "merge requests"],
    ["Merge Requests Backend", "merge requests"],
    ["Source Code Frontend", "source code"],
    ["Source Code GraphQL", "source code"],
    ["Code Owners Optional", "code owners"],
    ["Category:Authorization", "authorization"],
    ["Category:Authorization Backend", "authorization"],
    ["Backend and/or Frontend", "backend and/or"],
  ])("%s -> %s", (input, out) => {
    expect(normalizeSection(input)).toBe(out);
  });
});

describe("domainForSection", () => {
  it.each([
    ["Merge Requests Backend", "merge-requests"],
    ["Code Owners", "merge-requests"],
    ["Category:Source Code Frontend", "source-code"],
    ["Authorization", "authorization"],
  ])("maps alias %s -> %s", (section, domain) => {
    expect(domainForSection(section, map)).toBe(domain);
  });

  it.each(["Database", "Maintainers", "Backend", "Frontend", "Backend and/or Frontend"])(
    "excluded section %s is never a domain",
    (section) => {
      expect(domainForSection(section, map)).toBeNull();
    },
  );

  it("an unaliased section is never mapped to another section's domain", () => {
    // The contract doesn't say what an unaliased, non-excluded section maps to (see report).
    expect(domainForSection("Merge", map)).not.toBe("merge-requests");
    expect(domainForSection("Pipeline Authoring", map)).not.toBe("verify");
  });

  it("uses the map it is given, not a built-in one", () => {
    const m: DomainMap = {
      exclude: ["merge requests"],
      aliases: { widgets: "widgets-domain" },
      fallback: [],
    };
    expect(domainForSection("Widgets Backend", m)).toBe("widgets-domain");
    expect(domainForSection("Merge Requests", m)).toBeNull();
  });
});

describe("classifyFile", () => {
  it("takes the domain from CODEOWNERS, ignoring excluded catch-all sections", () => {
    expect(classifyFile("app/models/merge_request.rb", co, map)).toEqual({
      path: "app/models/merge_request.rb",
      domains: ["merge-requests"],
      source: "codeowners",
    });
  });

  it("an excluded co-owner section doesn't add a domain", () => {
    const r = classifyFile("app/models/protected_branch.rb", co, map);
    expect(r.domains).toEqual(["source-code"]);
    expect(r.source).toBe("codeowners");
  });

  it("a file owned by two domains gets both", () => {
    const r = classifyFile("ee/app/policies/merge_request_policy.rb", co, map);
    expect([...r.domains].sort()).toEqual(["authorization", "merge-requests"]);
    expect(r.source).toBe("codeowners");
  });

  it("CODEOWNERS wins over a matching fallback pattern", () => {
    // Path matches the merge_request fallback, but Source Code owns it.
    const r = classifyFile("app/services/merge_requests/push_options_handler_service.rb", co, map);
    expect(r.domains).toEqual(["source-code"]);
    expect(r.source).toBe("codeowners");
  });

  it("uses the fallback when only excluded sections own the file", () => {
    expect(classifyFile("app/services/merge_requests/approval_service.rb", co, map)).toEqual({
      path: "app/services/merge_requests/approval_service.rb",
      domains: ["merge-requests"],
      source: "fallback",
    });
    expect(classifyFile("app/policies/group_policy.rb", co, map).domains).toEqual([
      "authorization",
    ]);
  });

  it("uses the fallback for files no section owns at all", () => {
    const r = classifyFile(
      "app/assets/javascripts/diffs/store/actions.js",
      parseCodeowners("[Merge Requests] @x\n/app/models/merge_request.rb\n"),
      map,
    );
    expect(r).toMatchObject({ domains: ["merge-requests"], source: "fallback" });
  });

  it("reports none when neither CODEOWNERS nor the fallback place the file", () => {
    expect(classifyFile("app/models/abuse_report.rb", co, map)).toEqual({
      path: "app/models/abuse_report.rb",
      domains: [],
      source: "none",
    });
  });

  it("doesn't use the fallback for a file a non-excluded (unmapped) section owns", () => {
    // domain-map.yaml: fallback is "used only for production files that no non-excluded section owns".
    const r = classifyFile("app/models/ci/pipeline_schedule.rb", co, map);
    expect(r.source).not.toBe("fallback");
    expect(r.domains).not.toContain("verify");
  });
});

describe("isProductionFile", () => {
  it.each([
    "app/models/merge_request.rb",
    "ee/app/services/merge_requests/approval_service.rb",
    "lib/api/merge_requests.rb",
    "app/assets/javascripts/diffs/store/actions.js",
    "app/views/projects/merge_requests/show.html.haml",
  ])("implementation file %s is production", (p) => {
    expect(isProductionFile(p)).toBe(true);
  });

  it.each([
    "spec/models/merge_request_spec.rb",
    "ee/spec/services/merge_requests/approval_service_spec.rb",
    "spec/frontend/diffs/store/actions_spec.js",
    "qa/qa/specs/features/browser_ui/3_create/merge_request/merge_spec.rb",
    "doc/user/project/merge_requests/_index.md",
    "CHANGELOG.md",
    ".gitlab/ci/rails.gitlab-ci.yml",
    "scripts/review_apps/review-apps.sh",
  ])("spec, doc or tooling file %s is not production", (p) => {
    expect(isProductionFile(p)).toBe(false);
  });
});

describe("isFeatureFlagFile", () => {
  it("recognizes feature flag definitions in CE and EE", () => {
    expect(isFeatureFlagFile("config/feature_flags/wip/merge_when_checks_pass.yml")).toBe(true);
    expect(isFeatureFlagFile("ee/config/feature_flags/beta/custom_role_branch_rules.yml")).toBe(
      true,
    );
  });

  it("does not flag ordinary code", () => {
    expect(isFeatureFlagFile("app/models/merge_request.rb")).toBe(false);
    expect(isFeatureFlagFile("lib/feature.rb")).toBe(false);
  });
});

describe("isDependencyFile", () => {
  it.each(["Gemfile", "Gemfile.lock", "package.json", "yarn.lock"])(
    "%s is a dependency file",
    (p) => {
      expect(isDependencyFile(p)).toBe(true);
    },
  );

  it("does not flag ordinary code", () => {
    expect(isDependencyFile("app/models/merge_request.rb")).toBe(false);
  });
});
