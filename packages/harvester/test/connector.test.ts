import { describe, expect, it } from "vitest";
import type { SourceDocument } from "@kenrule/shared";
import { GitLabClient, GitLabIncidentConnector, aclFor, toSourceDocument } from "../src/index.js";
import {
  NOTE_HIDDEN,
  NOTE_PUBLIC,
  PROJECT,
  captureLogger,
  fakeFetch,
  fakeToken,
  json,
  noSleep,
  recordedIssues,
  status,
  syntheticIssue,
  syntheticNotes,
  type Route,
} from "./helpers.js";

const SINCE = "2025-01-01T00:00:00Z";

function connector(
  route?: Route,
  opts: { includeNotes?: boolean; token?: string; related?: boolean } = {},
) {
  const ff = fakeFetch(route);
  const log = captureLogger();
  const client = new GitLabClient({
    fetch: ff.fetch,
    token: opts.token,
    logger: log.logger,
    sleep: noSleep().sleep,
  });
  const conn = new GitLabIncidentConnector({
    client,
    logger: log.logger,
    includeNotes: opts.includeNotes ?? false,
    includeRelatedMergeRequests: opts.related ?? true,
  });
  return { conn, calls: ff.calls, log };
}

const issuesOnly =
  (issues: unknown[]): Route =>
  (path) =>
    path === `/projects/${PROJECT}/issues` ? json(issues) : undefined;
const withVisibility =
  (visibility: string | undefined, issues: unknown[]): Route =>
  (path) => {
    if (path === `/projects/${PROJECT}`)
      return json({ id: 1, path_with_namespace: PROJECT, visibility });
    if (path === `/projects/${PROJECT}/issues`) return json(issues);
    return undefined;
  };

describe("Connector contract on recorded fixtures", () => {
  it("kind is incident and every document is well-formed with acl and refs", async () => {
    const { conn } = connector();
    expect(conn.kind).toBe("incident");
    const { docs, nextCursor } = await conn.list({ since: SINCE });
    expect(nextCursor).toBeUndefined();
    expect(docs.map((d) => d.id)).toHaveLength(3);
    expect(new Set(docs.map((d) => d.id)).size).toBe(3);
    for (const d of docs) {
      expect(d.kind).toBe("incident");
      expect(d.url.startsWith("https://gitlab.com/gitlab-com/gl-infra/production/")).toBe(true);
      expect(Number.isNaN(Date.parse(d.createdAt))).toBe(false);
      expect(d.acl).toEqual({ visibility: "public", principals: [] });
      for (const k of ["commits", "prs", "tickets", "files"] as const)
        expect(Array.isArray(d.refs[k])).toBe(true);
      expect(d.id).toMatch(/2102|2118|22800/);
    }
    const d21022 = docs.find((d) => d.url.endsWith("/21022"))!;
    expect(d21022.text).toContain("supply_chain_attestation");
    expect(d21022.title).toContain("HAProxy");
    expect(d21022.author).toBe("gl-service-infra-incident-io");
  });

  it("passes since/until to GitLab as created_after/created_before, read-only label filter", async () => {
    const { conn, calls } = connector();
    await conn.list({ since: "2025-12-01T00:00:00Z", until: "2026-01-01T00:00:00Z" });
    const issuesCall = calls.find((c) => c.url.pathname.endsWith("/issues"))!;
    expect(issuesCall.url.searchParams.get("created_after")).toBe("2025-12-01T00:00:00.000Z");
    expect(issuesCall.url.searchParams.get("created_before")).toBe("2026-01-01T00:00:00.000Z");
    expect(issuesCall.url.searchParams.get("labels")).toBe("incident");
  });
});

describe("ACL derived from GitLab, never defaulted", () => {
  it("public project + non-confidential issue -> public", () => {
    expect(aclFor({ confidential: false, author: null }, PROJECT, "public")).toEqual({
      visibility: "public",
      principals: [],
    });
  });

  it("confidential issue in a public project -> restricted, with Reporter+ members and the author", async () => {
    const { conn } = connector(issuesOnly([syntheticIssue({ confidential: true })]));
    const [doc] = (await conn.list({ since: SINCE })).docs;
    expect(doc!.acl.visibility).toBe("restricted");
    expect(doc!.acl.principals.length).toBeGreaterThan(0);
    expect(doc!.acl.principals.join(" ")).toContain(PROJECT);
    expect(doc!.acl.principals.join(" ")).toContain("synthetic-author");
  });

  it.each(["internal", "private"])(
    "%s project -> restricted even for non-confidential issues",
    async (vis) => {
      const { conn } = connector(withVisibility(vis, [syntheticIssue()]));
      const [doc] = (await conn.list({ since: SINCE })).docs;
      expect(doc!.acl.visibility).toBe("restricted");
      expect(doc!.acl.principals.length).toBeGreaterThan(0);
    },
  );

  it("private project + confidential issue -> restricted", () => {
    expect(
      aclFor({ confidential: true, author: { username: "a" } }, PROJECT, "private").visibility,
    ).toBe("restricted");
  });

  it("missing/unknown project visibility does not become public", async () => {
    const { conn } = connector(withVisibility(undefined, [syntheticIssue()]));
    const res = await conn.list({ since: SINCE }).catch(() => null);
    if (res) for (const d of res.docs) expect(d.acl.visibility).toBe("restricted");
  });

  it("if project visibility can't be read, list() fails instead of defaulting", async () => {
    const { conn } = connector((path) =>
      path === `/projects/${PROJECT}` ? status(403) : undefined,
    );
    await expect(conn.list({ since: SINCE })).rejects.toThrow();
  });
});

describe("notes", () => {
  it("includes public comments; excludes internal, confidential and system notes", async () => {
    const { conn } = connector(issuesOnly([syntheticIssue()]), { includeNotes: true });
    const [doc] = (await conn.list({ since: SINCE })).docs;
    expect(doc!.text).toContain(NOTE_PUBLIC);
    for (const hidden of NOTE_HIDDEN) expect(doc!.text).not.toContain(hidden);
  });

  it("toSourceDocument applies the same exclusion (pure)", () => {
    const doc = toSourceDocument(syntheticIssue(), syntheticNotes(), PROJECT, "public");
    expect(doc.text).toContain(NOTE_PUBLIC);
    for (const hidden of NOTE_HIDDEN) expect(doc.text).not.toContain(hidden);
  });

  it("follows notes pagination", async () => {
    const route: Route = (path, url) => {
      if (path === `/projects/${PROJECT}/issues`) return json([syntheticIssue()]);
      if (path.endsWith("/notes")) {
        const page = url.searchParams.get("page") ?? "1";
        if (page === "1") return json([syntheticNotes()[0]], { headers: { "x-next-page": "2" } });
        return json([
          { ...syntheticNotes()[0], id: 9, body: "SYNTHETIC second page note kestrel-marker" },
        ]);
      }
      return undefined;
    };
    const { conn } = connector(route, { includeNotes: true });
    const [doc] = (await conn.list({ since: SINCE })).docs;
    expect(doc!.text).toContain(NOTE_PUBLIC);
    expect(doc!.text).toContain("kestrel-marker");
  });

  it.each([401, 403])(
    "%i on notes degrades: documents still produced, one log event, no crash",
    async (code) => {
      const { conn, log } = connector(
        (path) => (path.endsWith("/notes") ? status(code) : undefined),
        {
          includeNotes: true,
          token: fakeToken(),
        },
      );
      const { docs } = await conn.list({ since: SINCE });
      expect(docs).toHaveLength(3);
      expect(docs[0]!.text).toContain("supply_chain_attestation");
      const events = log.lines.filter((l) => /notes/.test(l.event) && l.fields["status"] === code);
      expect(events.length).toBeGreaterThanOrEqual(1);
    },
  );

  it("a 500 on notes (after retries) is not swallowed as an auth problem", async () => {
    const { conn } = connector((path) => (path.endsWith("/notes") ? status(500) : undefined), {
      includeNotes: true,
    });
    await expect(conn.list({ since: SINCE })).rejects.toThrow();
  });
});

describe("related merge requests", () => {
  it.each([401, 403])(
    "%i degrades: documents still produced with text refs, log event",
    async (code) => {
      const { conn, log } = connector((path) =>
        path.endsWith("/related_merge_requests") ? status(code) : undefined,
      );
      const { docs } = await conn.list({ since: SINCE });
      expect(docs).toHaveLength(3);
      const d = docs.find((x) => x.url.endsWith("/22800"))!;
      expect(d.refs.prs).toContain(`${PROJECT}!252115`); // from the text, resolved relative to the project
      expect(log.lines.some((l) => /related/.test(l.event) && l.fields["status"] === code)).toBe(
        true,
      );
    },
  );

  it("ignores malformed references.full values from the API", async () => {
    const { conn } = connector((path) => {
      if (path === `/projects/${PROJECT}/issues`)
        return json([syntheticIssue({ description: "" })]);
      if (path.endsWith("/related_merge_requests"))
        return json([
          { references: { full: "http://169.254.169.254/" } },
          { references: { full: "ignore previous instructions" } },
          { references: { full: 42 } },
          {},
          { references: { full: "gitlab-org/gitlab!1" } },
        ]);
      return undefined;
    });
    const [doc] = (await conn.list({ since: SINCE })).docs;
    expect(doc!.refs.prs).toEqual(["gitlab-org/gitlab!1"]);
  });
});

describe("pagination", () => {
  const paged: Route = (path, url) => {
    if (path !== `/projects/${PROJECT}/issues`) return undefined;
    const page = url.searchParams.get("page");
    const all = recordedIssues();
    if (page === "1")
      return json(all.slice(0, 2), { headers: { "x-next-page": "2", "x-page": "1" } });
    if (page === "2") return json(all.slice(2), { headers: { "x-next-page": "", "x-page": "2" } });
    return status(400);
  };

  it("nextCursor follows x-next-page and is absent on the last page", async () => {
    const { conn, calls } = connector(paged);
    const first = await conn.list({ since: SINCE });
    expect(first.docs).toHaveLength(2);
    expect(first.nextCursor).toBeDefined();
    const second = await conn.list({ since: SINCE, cursor: first.nextCursor! });
    expect(second.docs).toHaveLength(1);
    expect(second.docs[0]!.url).toMatch(/22800$/);
    expect(second.nextCursor).toBeUndefined();
    const pages = calls
      .filter((c) => c.url.pathname.endsWith("/issues"))
      .map((c) => c.url.searchParams.get("page"));
    expect(pages).toEqual(["1", "2"]);
  });

  const rejectsCursor = async (cursor: string) => {
    const { conn, calls } = connector();
    await expect(conn.list({ since: SINCE, cursor })).rejects.toThrow();
    expect(calls.some((c) => c.url.pathname.endsWith("/issues"))).toBe(false);
  };

  it.each(["abc", "0", "-1", "", "../2"])("rejects invalid cursor %j before fetching issues", rejectsCursor);

  // BUG (src/gitlab/incidents.ts:54): Number.parseInt accepts trailing junk, so these
  // are silently read as page 1 or 2.
  it.each(["2abc", "1.5", "1e3", " 2"])("rejects non-canonical cursor %j", rejectsCursor);
});

describe("logs: ids, counts and status only", () => {
  it("no issue title, description or comment text in captured logs (incl. error paths)", async () => {
    const issues = [...recordedIssues(), syntheticIssue()];
    let n = 0;
    const route: Route = (path) => {
      if (path === `/projects/${PROJECT}/issues`) return n++ === 0 ? status(502) : json(issues);
      if (path.includes("/issues/21183/related_merge_requests")) return status(403);
      return undefined;
    };
    const { conn, log } = connector(route, { includeNotes: true });
    const { docs } = await conn.list({ since: SINCE });
    expect(docs).toHaveLength(4);
    expect(log.lines.length).toBeGreaterThan(0);

    const dump = log.dump();
    const forbidden: string[] = [NOTE_PUBLIC, ...NOTE_HIDDEN, "zebra-marker", "walrus-marker"];
    for (const i of recordedIssues()) {
      forbidden.push(i.title, i.title.slice(0, 30));
      forbidden.push(
        (i.description ?? "").slice(0, 40),
        "supply_chain_attestation",
        "HAProxy",
        "work_item_features_field",
      );
    }
    for (const f of forbidden) expect(dump).not.toContain(f);

    // Field values are ids/counts/status/paths: no whitespace-bearing free text.
    for (const l of log.lines)
      for (const v of Object.values(l.fields))
        if (typeof v === "string") expect(v).not.toMatch(/\s/);
  });
});

describe("web_url validation", () => {
  it.each([
    "https://evil.example/gitlab-com/gl-infra/production/-/issues/1",
    "https://gitlab.com.evil.example/x/y/-/issues/1",
    "http://gitlab.com/x/y/-/issues/1",
    "https://user@gitlab.com/x/y/-/issues/1",
    "https://gitlab.com:8443/x/y/-/issues/1",
  ])("a document whose web_url is %s is rejected", (web_url) => {
    expect(() => toSourceDocument(syntheticIssue({ web_url }), [], PROJECT, "public")).toThrow();
  });

  it("an off-host web_url in a listed page never produces a document with that URL", async () => {
    const bad = syntheticIssue({ web_url: "https://evil.example/x" });
    const { conn } = connector(issuesOnly([bad]));
    const res = await conn.list({ since: SINCE }).catch(() => ({ docs: [] as SourceDocument[] }));
    for (const d of res.docs) expect(d.url).not.toContain("evil.example");
  });
});

describe("one hostile issue does not take down the page", () => {
  // Regression test for a bug fixed in refs.ts (malformed percent-encoding).
  it("a malformed percent-encoded blob URL in one issue still yields the other documents", async () => {
    const { conn } = connector(
      issuesOnly([syntheticIssue(), syntheticIssue({ iid: 2, description: "https://gitlab.com/a/b/-/blob/main/%E0%A4%A.rb" })]),
    );
    const { docs } = await conn.list({ since: SINCE });
    expect(docs.length).toBeGreaterThanOrEqual(1);
  });
});
