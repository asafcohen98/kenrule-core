import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GitLabClient,
  GitLabIncidentConnector,
  assertGitLabUrl,
  projectPath,
} from "../src/index.js";
import { PROJECT, captureLogger, fakeFetch, fakeToken, json, noSleep, status } from "./helpers.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

const SINCE = "2025-01-01T00:00:00Z";

describe("read-only: GET to https://gitlab.com/api/v4 only, no redirects", () => {
  it("every request a full list() makes (with notes and related MRs) is a GET to the API base", async () => {
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch, token: fakeToken(), sleep: noSleep().sleep });
    const conn = new GitLabIncidentConnector({
      client,
      includeNotes: true,
      includeRelatedMergeRequests: true,
    });
    const { docs } = await conn.list({ since: SINCE });

    expect(docs).toHaveLength(3);
    // project + issues + (notes + related) x 3
    expect(calls).toHaveLength(8);
    for (const c of calls) {
      expect(c.method).toBe("GET");
      expect(c.url.origin).toBe("https://gitlab.com");
      expect(c.url.pathname.startsWith("/api/v4/")).toBe(true);
      expect(c.url.username).toBe("");
      // undefined means the fetch default, which is "follow"
      expect(["error", "manual"]).toContain(c.redirect);
    }
  });

  it("a redirect response is not followed: no request to the Location host", async () => {
    const { fetch, calls } = fakeFetch((path, _url, call) => {
      if (path === `/projects/${PROJECT}`) {
        if (call.redirect === "error") throw new TypeError("redirect mode is set to error");
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest" },
        });
      }
      return undefined;
    });
    const client = new GitLabClient({
      fetch,
      token: undefined,
      maxRetries: 0,
      sleep: noSleep().sleep,
    });
    await expect(client.get(projectPath(PROJECT))).rejects.toThrow();
    expect(calls.every((c) => c.url.hostname === "gitlab.com")).toBe(true);
  });

  it("refuses to build a request path that escapes /api/v4", async () => {
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch, token: undefined });
    await expect(client.get("/projects/../../admin")).rejects.toThrow();
    await expect(client.get("//evil.example/x")).rejects.toThrow();
    await expect(client.get("projects/1")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("token", () => {
  it("is sent as a header (never in the URL) when configured via options", async () => {
    const token = fakeToken();
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch, token });
    await client.get(projectPath(PROJECT));
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    const authHeaders = [c.headers.get("private-token"), c.headers.get("authorization")];
    expect(authHeaders.some((h) => h?.includes(token))).toBe(true);
    expect(c.url.toString()).not.toContain(token);
  });

  it("is read from process.env.GITLAB_TOKEN by default", async () => {
    const token = fakeToken();
    vi.stubEnv("GITLAB_TOKEN", token);
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch });
    expect(client.authenticated).toBe(true);
    await client.get(projectPath(PROJECT));
    expect(JSON.stringify([...calls[0]!.headers])).toContain(token);
  });

  it("without a token, no auth header of any kind is sent", async () => {
    vi.stubEnv("GITLAB_TOKEN", "");
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch });
    expect(client.authenticated).toBe(false);
    const conn = new GitLabIncidentConnector({ client });
    await conn.list({ since: SINCE });
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.headers.has("private-token")).toBe(false);
      expect(c.headers.has("authorization")).toBe(false);
      expect(c.headers.has("job-token")).toBe(false);
    }
  });

  it("never appears in logs, error messages, or documents (success, retries, and failure paths)", async () => {
    const token = fakeToken();
    const log = captureLogger();
    let projectHits = 0;
    const { fetch } = fakeFetch((path) => {
      if (path === `/projects/${PROJECT}` && projectHits++ === 0) return status(503);
      if (path.endsWith("/notes")) return status(401);
      return undefined;
    });
    const client = new GitLabClient({ fetch, token, logger: log.logger, sleep: noSleep().sleep });
    const conn = new GitLabIncidentConnector({ client, logger: log.logger, includeNotes: true });
    const { docs } = await conn.list({ since: SINCE });
    expect(JSON.stringify(docs)).not.toContain(token);

    const failing = new GitLabClient({
      fetch: fakeFetch(() => status(403)).fetch,
      token,
      logger: log.logger,
    });
    const err: unknown = await failing.get(projectPath(PROJECT)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).not.toContain(token);
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain(token);

    expect(log.lines.length).toBeGreaterThan(0);
    expect(log.dump()).not.toContain(token);
    expect(log.dump()).not.toContain(token.slice(4)); // no partial token either
  });
  it("an empty token counts as no token: not authenticated, no auth header", async () => {
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch, token: "" });
    expect(client.authenticated).toBe(false);
    await client.get(projectPath(PROJECT));
    expect(calls[0]!.headers.has("private-token")).toBe(false);
    expect(calls[0]!.headers.has("authorization")).toBe(false);
  });

  it("never appears in logs when a network error is retried", async () => {
    const token = fakeToken();
    const log = captureLogger();
    let n = 0;
    const { fetch, calls } = fakeFetch(() => {
      if (n++ === 0) throw new TypeError("fetch failed");
      return undefined;
    });
    const client = new GitLabClient({ fetch, token, logger: log.logger, sleep: noSleep().sleep });
    await client.get(projectPath(PROJECT));
    expect(calls).toHaveLength(2);
    expect(log.lines.length).toBeGreaterThan(0);
    expect(log.dump()).not.toContain(token);
  });
});

describe("backoff", () => {
  it("retries 429 honoring Retry-After via the injected sleep, then succeeds", async () => {
    let n = 0;
    const { fetch, calls } = fakeFetch((path) => {
      if (path === `/projects/${PROJECT}` && n++ === 0) return status(429, { "retry-after": "7" });
      return undefined;
    });
    const s = noSleep();
    const client = new GitLabClient({ fetch, token: undefined, sleep: s.sleep });
    const project = await client.get<{ visibility: string }>(projectPath(PROJECT));
    expect(project.visibility).toBe("public");
    expect(calls).toHaveLength(2);
    expect(s.waits).toEqual([7000]);
  });

  it.each([500, 502, 503, 504])("retries %i with a positive backoff", async (code) => {
    let n = 0;
    const { fetch, calls } = fakeFetch((path) =>
      path === `/projects/${PROJECT}` && n++ < 2 ? status(code) : undefined,
    );
    const s = noSleep();
    const client = new GitLabClient({ fetch, token: undefined, sleep: s.sleep, maxRetries: 5 });
    await client.get(projectPath(PROJECT));
    expect(calls).toHaveLength(3);
    expect(s.waits).toHaveLength(2);
    for (const w of s.waits) expect(w).toBeGreaterThan(0);
  });

  it.each([400, 401, 403, 404, 422])("does not retry %i", async (code) => {
    const { fetch, calls } = fakeFetch(() => status(code));
    const s = noSleep();
    const client = new GitLabClient({ fetch, token: undefined, sleep: s.sleep, maxRetries: 5 });
    await expect(client.get(projectPath(PROJECT))).rejects.toMatchObject({ status: code });
    expect(calls).toHaveLength(1);
    expect(s.waits).toHaveLength(0);
  });

  it("gives up after maxRetries (maxRetries + 1 attempts) and surfaces the status", async () => {
    const { fetch, calls } = fakeFetch(() => status(429, { "retry-after": "1" }));
    const s = noSleep();
    const client = new GitLabClient({ fetch, token: undefined, sleep: s.sleep, maxRetries: 3 });
    await expect(client.get(projectPath(PROJECT))).rejects.toMatchObject({ status: 429 });
    expect(calls).toHaveLength(4);
    expect(s.waits).toHaveLength(3);
  });

  it("honors Retry-After as an HTTP-date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    try {
      let n = 0;
      const { fetch } = fakeFetch(() =>
        n++ === 0 ? status(429, { "retry-after": "Thu, 03 Dec 2026 12:00:10 GMT" }) : json({}),
      );
      const s = noSleep();
      const client = new GitLabClient({ fetch, token: undefined, sleep: s.sleep });
      await client.get(projectPath(PROJECT));
      expect(s.waits).toEqual([10_000]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps an absurd Retry-After instead of sleeping for it", async () => {
    let n = 0;
    const { fetch } = fakeFetch(() =>
      n++ === 0 ? status(429, { "retry-after": "999999" }) : json({}),
    );
    const s = noSleep();
    const client = new GitLabClient({ fetch, token: undefined, sleep: s.sleep });
    await client.get(projectPath(PROJECT));
    expect(s.waits[0]).toBeLessThanOrEqual(5 * 60_000);
  });
});

describe("SSRF guard", () => {
  it("accepts https://gitlab.com URLs", () => {
    expect(assertGitLabUrl("https://gitlab.com/api/v4/projects/1").hostname).toBe("gitlab.com");
    expect(assertGitLabUrl(new URL("https://gitlab.com/a/b/-/issues/1")).pathname).toBe(
      "/a/b/-/issues/1",
    );
  });

  it.each([
    "http://gitlab.com/api/v4/projects/1",
    "https://gitlab.com.evil.example/api/v4",
    "https://evil.example/gitlab.com",
    "https://evil.example/?h=gitlab.com",
    "https://sub.gitlab.com/api/v4",
    "https://user:pw@gitlab.com/api/v4",
    "https://user@gitlab.com/api/v4",
    "https://gitlab.com:8443/api/v4",
    "https://gitlab.com:443@evil.example/",
    "https://169.254.169.254/latest/meta-data",
    "https://127.0.0.1/",
    "https://[::1]/",
    "file:///etc/passwd",
    "ftp://gitlab.com/",
    "javascript:alert(1)",
  ])("rejects %s", (u) => {
    expect(() => assertGitLabUrl(u)).toThrow();
  });

  it("rejects strings that are not URLs at all", () => {
    expect(() => assertGitLabUrl("gitlab.com/api/v4")).toThrow();
  });

  it("projectPath encodes a valid group/project path", () => {
    expect(projectPath(PROJECT)).toBe("/projects/gitlab-com%2Fgl-infra%2Fproduction");
  });

  it.each([
    "/group/project",
    "group/project/",
    "group//project",
    "group/project?private_token=x",
    "group/project#x",
    "group/pro ject",
    "group%2F..%2Fadmin",
    "",
    "single",
  ])("projectPath rejects %j", (p) => {
    expect(() => projectPath(p)).toThrow();
  });

  // Regression (was a bug: the projectPath regex allowed ".." as a segment).
  // Regression tests: traversal segments are rejected.
  it.each(["../admin", "group/../../admin", "group/..", "group/project/../../users"])(
    "projectPath rejects traversal %j",
    (p) => {
      expect(() => projectPath(p)).toThrow();
    },
  );

  it("the connector rejects a traversal project at construction (src/gitlab/incidents.ts:40)", () => {
    const { fetch } = fakeFetch();
    const client = new GitLabClient({ fetch, token: undefined });
    expect(() => new GitLabIncidentConnector({ client, project: "../../admin" })).toThrow();
  });

  it("defense in depth: a traversal project never reaches fetch", async () => {
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch, token: undefined });
    for (const project of ["../../admin", "group/../../admin", "group/project/../../users"]) {
      const run = async () => {
        const conn = new GitLabIncidentConnector({ client, project });
        return conn.list({ since: "2025-01-01T00:00:00Z" });
      };
      await expect(run()).rejects.toThrow();
    }
    expect(calls).toHaveLength(0);
  });

  it("the connector rejects a malformed project at construction, before any fetch", () => {
    const { fetch, calls } = fakeFetch();
    const client = new GitLabClient({ fetch, token: undefined });
    expect(() => new GitLabIncidentConnector({ client, project: "group/project?x=1" })).toThrow();
    expect(() => new GitLabIncidentConnector({ client, project: "single" })).toThrow();
    expect(calls).toHaveLength(0);
  });
});
