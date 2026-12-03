import { describe, expect, it } from "vitest";
import { GitLabClient, GitLabIncidentConnector, extractRefs } from "../src/index.js";
import { PROJECT, fakeFetch, noSleep } from "./helpers.js";

const P = "group/proj";
const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("extractRefs: explicit references only", () => {
  it("MR refs: relative !123, qualified group/proj!123, MR URLs", () => {
    const r = extractRefs(
      "fixed in !123, see also other/repo!45 and https://gitlab.com/gitlab-org/gitlab/-/merge_requests/211092/diffs",
      P,
    );
    expect(r.prs).toEqual(
      expect.arrayContaining([`${P}!123`, "other/repo!45", "gitlab-org/gitlab!211092"]),
    );
    expect(r.prs).toHaveLength(3);
  });

  it("issue refs: #12, group/proj#34, issue/work_item/incident URLs", () => {
    const r = extractRefs(
      "dup of #12 and a/b#34; https://gitlab.com/x/y/-/issues/5 https://gitlab.com/x/y/-/work_items/6 https://gitlab.com/x/y/-/incidents/7",
      P,
    );
    expect(r.tickets).toEqual(
      expect.arrayContaining([`${P}#12`, "a/b#34", "x/y#5", "x/y#6", "x/y#7"]),
    );
  });

  it("commits: commit URLs and bare 40-char SHAs", () => {
    const r = extractRefs(
      `reverted https://gitlab.com/a/b/-/commit/${SHA} and ${SHA.replace(/^0/, "f")}`,
      P,
    );
    expect(r.commits).toEqual(expect.arrayContaining([`a/b@${SHA}`, SHA.replace(/^0/, "f")]));
  });

  it("files: plain paths and blob URLs", () => {
    const r = extractRefs(
      "broke app/models/ci/bridge.rb:42 — see https://gitlab.com/a/b/-/blob/master/lib/gitlab/foo.rb#L10",
      P,
    );
    expect(r.files).toEqual(
      expect.arrayContaining(["app/models/ci/bridge.rb", "a/b:lib/gitlab/foo.rb"]),
    );
  });

  it("does not invent refs from things that only look like numbers or hashes", () => {
    const r = extractRefs(
      "Severity 3, 0.157% error rate, 5xx, INC-6385, color #fff, a 39-char 0123456789abcdef0123456789abcdef0123456 and 41-char 0123456789abcdef0123456789abcdef012345678",
      P,
    );
    expect(r.commits).toEqual([]);
    expect(r.prs).toEqual([]);
    expect(r.files).toEqual([]);
  });

  it("does not read short refs out of the path of non-GitLab URLs", () => {
    const r = extractRefs("https://evil.example/x/y#99 https://evil.example/a/b!7 http://169.254.169.254/c/d#5", P);
    expect(r).toEqual({ commits: [], prs: [], tickets: [], files: [] });
  });

  it("ignores links to other hosts, including look-alikes", () => {
    const r = extractRefs(
      "https://gitlab.com.evil.example/a/b/-/merge_requests/9 https://evil.example/gitlab.com/a/b/-/issues/9 https://github.com/a/b/pull/9",
      P,
    );
    expect(r).toEqual({ commits: [], prs: [], tickets: [], files: [] });
  });

  // BUG (src/gitlab/refs.ts:216): decodeURIComponent throws URIError on malformed input,
  // and toSourceDocument doesn't catch it, so one issue's text fails the whole list() page.
  it("never throws on malformed percent-encoding in a blob URL (untrusted text)", () => {
    expect(() => extractRefs("https://gitlab.com/a/b/-/blob/main/%E0%A4%A.rb", P)).not.toThrow();
  });

  // BUG (src/gitlab/refs.ts:216): %2F-encoded ".." segments decode into a traversal path in refs.files.
  it("does not emit traversal paths from blob URLs", () => {
    const r = extractRefs("https://gitlab.com/a/b/-/blob/main/..%2F..%2Fetc%2Fpasswd.rb", P);
    for (const f of r.files) expect(f).not.toContain("..");
  });
});

describe("refs on recorded fixtures (with related MRs merged)", () => {
  async function docs() {
    const { fetch } = fakeFetch();
    const client = new GitLabClient({ fetch, token: undefined, sleep: noSleep().sleep });
    const conn = new GitLabIncidentConnector({ client, includeRelatedMergeRequests: true });
    return (await conn.list({ since: "2025-01-01T00:00:00Z" })).docs;
  }

  it("issue 21022 includes gitlab-org/gitlab!211092 and its revert from related_merge_requests", async () => {
    const d = (await docs()).find((x) => x.url.endsWith("/21022"))!;
    expect(d.refs.prs).toEqual(
      expect.arrayContaining([
        "gitlab-org/gitlab!211092",
        "gitlab-org/gitlab!217058",
        "gitlab-org/gitlab!224571",
      ]),
    );
    expect(d.refs.prs).toContain(`${PROJECT}!211092`); // the text's relative "!211092"
    expect(new Set(d.refs.prs).size).toBe(d.refs.prs.length);
    // incident.io links are not GitLab refs
    expect(JSON.stringify(d.refs)).not.toContain("incident.io");
    expect(d.refs.commits).toEqual([]);
  });

  it("issue 21183 includes the related revert MR", async () => {
    const d = (await docs()).find((x) => x.url.endsWith("/21183"))!;
    expect(d.refs.prs).toContain("gitlab-org/gitlab!221668");
  });

  it("issue 22800 includes the fix MR and the failing spec file path", async () => {
    const d = (await docs()).find((x) => x.url.endsWith("/22800"))!;
    expect(d.refs.prs).toContain("gitlab-org/gitlab!252115");
    expect(d.refs.files).toContain(
      "qa/specs/features/browser_ui/2_plan/milestone/assign_milestone_spec.rb",
    );
  });

  it("without related MRs, the gitlab-org/gitlab refs are absent (they come from the endpoint)", async () => {
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch, token: undefined });
    const conn = new GitLabIncidentConnector({ client, includeRelatedMergeRequests: false });
    const d = (await conn.list({ since: "2025-01-01T00:00:00Z" })).docs.find((x) =>
      x.url.endsWith("/21022"),
    )!;
    expect(d.refs.prs).not.toContain("gitlab-org/gitlab!211092");
    expect(calls.some((c) => c.url.pathname.includes("related_merge_requests"))).toBe(false);
  });
});
