import { describe, expect, it } from "vitest";
import { anchorIndex, tokens } from "../src/index.js";
import { P_API_MRS, P_CI_LINT, P_HYPHEN, P_MILESTONE, P_REFRESH } from "./helpers.js";

describe("tokens", () => {
  it("extracts file names, CamelCase and snake_case identifiers", () => {
    const t = tokens("refresh_service.rb broke RefreshService via merge_train_service");
    expect(t.has("refresh_service.rb")).toBe(true);
    expect(t.has("RefreshService")).toBe(true);
    expect(t.has("merge_train_service")).toBe(true);
  });

  it("extracts the last part of A::B", () => {
    expect(tokens("MergeTrains::RefreshService#execute").has("RefreshService")).toBe(true);
  });

  it("removes URLs before tokenizing", () => {
    const t = tokens("see https://gitlab.com/gitlab-org/gitlab/-/merge_requests/217856 today");
    expect(t.has("merge_requests")).toBe(false);
  });

  it("removes URL paths before tokenizing", () => {
    expect(tokens("open /dashboard/merge_requests please").has("merge_requests")).toBe(false);
  });

  it("returns a Set and is deterministic", () => {
    const s = "RefreshService and sidebar_reviewers.vue";
    expect(tokens(s)).toBeInstanceOf(Set);
    expect([...tokens(s)]).toEqual([...tokens(s)]);
  });
});

describe("anchorIndex", () => {
  it("indexes file name, CamelCase class name and snake_case stem, file name highest", () => {
    const idx = anchorIndex([P_REFRESH]);
    const file = idx.get("refresh_service.rb")?.find((h) => h.path === P_REFRESH);
    const cls = idx.get("RefreshService")?.find((h) => h.path === P_REFRESH);
    const stem = idx.get("refresh_service")?.find((h) => h.path === P_REFRESH);
    expect(file && cls && stem).toBeTruthy();
    expect(file!.confidence).toBeGreaterThan(cls!.confidence);
    expect(cls!.confidence).toBeGreaterThan(stem!.confidence);
    for (const h of [file!, cls!, stem!]) {
      expect(h.confidence).toBeGreaterThan(0);
      expect(h.confidence).toBeLessThan(1);
    }
  });

  it("indexes kebab-case stems of 8+ chars", () => {
    expect(anchorIndex([P_HYPHEN]).get("merge-train-widget")?.[0]?.path).toBe(P_HYPHEN);
  });

  it("does not index stems shorter than 8 chars", () => {
    expect(anchorIndex([P_CI_LINT]).has("ci_lint")).toBe(false);
  });

  it("does not index stems without _ or -", () => {
    expect(anchorIndex([P_MILESTONE]).has("milestone")).toBe(false);
  });

  it("only indexes the given paths", () => {
    const idx = anchorIndex([P_REFRESH, P_API_MRS]);
    for (const hits of idx.values()) {
      for (const h of hits) expect([P_REFRESH, P_API_MRS]).toContain(h.path);
    }
  });
});
