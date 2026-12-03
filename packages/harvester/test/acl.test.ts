import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceDocument } from "@kenrule/shared";
import {
  GitLabClient,
  GitLabIncidentConnector,
  effectiveVisibility,
  type GitLabProject,
} from "../src/index.js";
import {
  PROJECT,
  fakeFetch,
  fakeToken,
  json,
  noSleep,
  recordedProject,
  syntheticIssue,
  type Route,
} from "./helpers.js";

// Rule 4 (CLAUDE.md): ACL from the source's own permissions. A project's issues are
// public only if GitLab proves anyone can read them.
//  - Unauthenticated: an anonymous read of a public project proves public access.
//  - Authenticated: public only when visibility is public AND issues_access_level is "enabled".
//  - Unknown visibility: always private.

afterEach(() => {
  vi.unstubAllEnvs();
});

const SINCE = "2025-01-01T00:00:00Z";
const MEMBER = `gitlab:project:${PROJECT}:member`;

/** SYNTHETIC project responses (only visibility fields differ from the recorded one). */
function project(visibility: unknown, level?: unknown): GitLabProject {
  const p: Record<string, unknown> = { id: 7444821, path_with_namespace: PROJECT, visibility };
  if (level !== undefined) p["issues_access_level"] = level;
  return p as unknown as GitLabProject;
}

async function listWith(
  proj: GitLabProject | "recorded",
  opts: { token?: string | undefined; issues?: unknown[] } = {},
): Promise<{ docs: SourceDocument[]; authHeaderSent: boolean }> {
  const route: Route = (path) => {
    if (path === `/projects/${PROJECT}`) return proj === "recorded" ? undefined : json(proj);
    if (path === `/projects/${PROJECT}/issues` && opts.issues) return json(opts.issues);
    return undefined;
  };
  const { fetch, calls } = fakeFetch(route);
  const client = new GitLabClient({ fetch, token: opts.token, sleep: noSleep().sleep });
  const conn = new GitLabIncidentConnector({ client, includeNotes: false });
  const { docs } = await conn.list({ since: SINCE });
  return {
    docs,
    authHeaderSent: calls.some(
      (c) => c.headers.has("private-token") || c.headers.has("authorization"),
    ),
  };
}

describe("effectiveVisibility: unauthenticated", () => {
  it.each([null, undefined, "enabled"])(
    "public project (issues_access_level %j) -> public",
    (level) => {
      expect(effectiveVisibility(project("public", level), false)).toBe("public");
    },
  );

  it.each(["internal", "private", "secret", "", undefined, null, 1])(
    "visibility %j -> private",
    (vis) => {
      expect(effectiveVisibility(project(vis, "enabled"), false)).toBe("private");
    },
  );
});

describe("effectiveVisibility: authenticated", () => {
  it("public + issues enabled -> public", () => {
    expect(effectiveVisibility(project("public", "enabled"), true)).toBe("public");
  });

  it.each(["private", "disabled", null, undefined, "ENABLED", "everyone", ""])(
    "public + issues_access_level %j -> private",
    (level) => {
      expect(effectiveVisibility(project("public", level), true)).toBe("private");
    },
  );

  it.each([
    ["internal", "enabled"],
    ["internal", "private"],
    ["private", "enabled"],
    ["private", "private"],
  ])("%s + %s -> never public", (vis, level) => {
    expect(effectiveVisibility(project(vis, level), true)).not.toBe("public");
  });

  it("internal project with a members-only tracker is narrowed to private (not instance-wide)", () => {
    expect(effectiveVisibility(project("internal", "private"), true)).toBe("private");
  });

  it.each(["secret", "", undefined, null])(
    "unknown visibility %j -> private even with issues enabled",
    (vis) => {
      expect(effectiveVisibility(project(vis, "enabled"), true)).toBe("private");
    },
  );
});

describe("connector with a token", () => {
  const token = fakeToken();

  it("members-only tracker on a public project: no public documents, member principal", async () => {
    const { docs, authHeaderSent } = await listWith(project("public", "private"), { token });
    expect(authHeaderSent).toBe(true);
    expect(docs).toHaveLength(3);
    for (const d of docs) expect(d.acl).toEqual({ visibility: "restricted", principals: [MEMBER] });
  });

  it.each(["disabled", null, undefined, "unknown-level"])(
    "public project with issues_access_level %j: restricted to members",
    async (level) => {
      const { docs } = await listWith(project("public", level), { token });
      expect(docs.length).toBeGreaterThan(0);
      for (const d of docs)
        expect(d.acl).toEqual({ visibility: "restricted", principals: [MEMBER] });
    },
  );

  it("the re-recorded anonymous project.json (issues_access_level null) is not public under a token", async () => {
    expect(recordedProject().visibility).toBe("public");
    const { docs } = await listWith("recorded", { token });
    for (const d of docs) expect(d.acl.visibility).toBe("restricted");
  });

  it("public project with issues enabled: public", async () => {
    const { docs } = await listWith(project("public", "enabled"), { token });
    for (const d of docs) expect(d.acl).toEqual({ visibility: "public", principals: [] });
  });

  it("internal project with a members-only tracker: members only, not every authenticated user", async () => {
    const { docs } = await listWith(project("internal", "private"), { token });
    for (const d of docs) {
      expect(d.acl.visibility).toBe("restricted");
      expect(d.acl.principals).toEqual([MEMBER]);
    }
  });

  it("token from process.env.GITLAB_TOKEN also counts as authenticated", async () => {
    vi.stubEnv("GITLAB_TOKEN", token);
    const { fetch } = fakeFetch((path) =>
      path === `/projects/${PROJECT}` ? json(project("public", "private")) : undefined,
    );
    const conn = new GitLabIncidentConnector({
      client: new GitLabClient({ fetch }),
      includeNotes: false,
    });
    const { docs } = await conn.list({ since: SINCE });
    for (const d of docs) expect(d.acl.visibility).toBe("restricted");
  });

  it("a confidential issue stays restricted to Reporter+ and the author even when issues are enabled", async () => {
    const { docs } = await listWith(project("public", "enabled"), {
      token,
      issues: [syntheticIssue({ confidential: true })],
    });
    expect(docs[0]!.acl.visibility).toBe("restricted");
    expect(docs[0]!.acl.principals).toEqual(
      expect.arrayContaining([
        `gitlab:project:${PROJECT}:reporter+`,
        "gitlab:user:synthetic-author",
      ]),
    );
  });

  it.each(["secret", undefined])("unknown visibility %j: restricted", async (vis) => {
    const { docs } = await listWith(project(vis, "enabled"), { token });
    for (const d of docs) expect(d.acl).toEqual({ visibility: "restricted", principals: [MEMBER] });
  });
});

describe("connector without a token", () => {
  it("recorded anonymous project.json (issues_access_level null): public, no auth header", async () => {
    const { docs, authHeaderSent } = await listWith("recorded", { token: undefined });
    expect(authHeaderSent).toBe(false);
    expect(docs).toHaveLength(3);
    for (const d of docs) expect(d.acl).toEqual({ visibility: "public", principals: [] });
  });

  it("public project with issues_access_level omitted: public", async () => {
    const { docs } = await listWith(project("public"), { token: undefined });
    for (const d of docs) expect(d.acl.visibility).toBe("public");
  });

  it("an empty token counts as no token (anonymous mode)", async () => {
    const { docs, authHeaderSent } = await listWith("recorded", { token: "" });
    expect(authHeaderSent).toBe(false);
    for (const d of docs) expect(d.acl.visibility).toBe("public");
  });

  it.each(["internal", "private", "secret", undefined])(
    "visibility %j: restricted to members",
    async (vis) => {
      const { docs } = await listWith(project(vis), { token: undefined });
      for (const d of docs)
        expect(d.acl).toEqual({ visibility: "restricted", principals: [MEMBER] });
    },
  );
});
