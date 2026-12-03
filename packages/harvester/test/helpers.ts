import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { GitLabIssue, GitLabNote, GitLabProject, Logger, LogValue } from "../src/index.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/gitlab/", import.meta.url));

/** Recorded public fixtures (see fixtures/gitlab/README.md). */
export function recorded(name: string): unknown {
  return JSON.parse(readFileSync(`${FIXTURES}${name}`, "utf8"));
}

export const PROJECT = "gitlab-com/gl-infra/production";
export const recordedProject = (): GitLabProject => recorded("project.json") as GitLabProject;
export const recordedIssues = (): GitLabIssue[] => recorded("issues-page.json") as GitLabIssue[];
export const recordedRelated = (iid: number): unknown =>
  recorded(`related-mrs-${iid}.json`);

/** Fake token, assembled at runtime so no secret-looking literal is in the repo. */
export const fakeToken = (): string => "gl" + "pat-" + "Tq4".repeat(7);

// ---------------------------------------------------------------------------
// SYNTHETIC fixtures. Not recorded from GitLab: hand-written to exercise cases
// the public data doesn't contain (confidential issues, internal/system notes,
// prompt injection). Contain no customer or employer data.
// ---------------------------------------------------------------------------

export function syntheticIssue(overrides: Partial<GitLabIssue> = {}): GitLabIssue {
  return {
    id: 900000001,
    iid: 90001,
    project_id: 7444821,
    title: "SYNTHETIC incident title zebra-marker",
    description: "SYNTHETIC description walrus-marker",
    state: "opened",
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-02T00:00:00.000Z",
    closed_at: null,
    labels: ["incident"],
    confidential: false,
    web_url: "https://gitlab.com/gitlab-com/gl-infra/production/-/issues/90001",
    author: { username: "synthetic-author" },
    issue_type: "incident",
    ...overrides,
  };
}

export function syntheticNotes(): GitLabNote[] {
  return [
    {
      id: 1,
      body: "SYNTHETIC public comment otter-marker",
      system: false,
      created_at: "2026-10-01T01:00:00.000Z",
      author: { username: "commenter" },
    },
    {
      id: 2,
      body: "SYNTHETIC internal comment heron-marker",
      system: false,
      internal: true,
      created_at: "2026-10-01T02:00:00.000Z",
      author: { username: "insider" },
    },
    {
      id: 3,
      body: "SYNTHETIC confidential comment lynx-marker",
      system: false,
      confidential: true,
      created_at: "2026-10-01T03:00:00.000Z",
      author: { username: "insider" },
    },
    {
      id: 4,
      body: "SYNTHETIC system note changed the label puffin-marker",
      system: true,
      created_at: "2026-10-01T04:00:00.000Z",
      author: { username: "bot" },
    },
  ];
}

export const NOTE_PUBLIC = "otter-marker";
export const NOTE_HIDDEN = ["heron-marker", "lynx-marker", "puffin-marker"];

// ---------------------------------------------------------------------------
// Fake fetch
// ---------------------------------------------------------------------------

export interface Call {
  url: URL;
  method: string;
  headers: Headers;
  redirect: RequestInit["redirect"];
}

export type Route = (path: string, url: URL, call: Call) => Response | undefined;

export function json(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

export const status = (code: number, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ message: `${code}` }), { status: code, headers });

/**
 * A fetch that records every call and answers from `route` (first) then from the
 * recorded fixtures. Unknown paths get a 599 so a test notices an unexpected request.
 * `path` is the decoded pathname with the /api/v4 prefix removed.
 */
export function fakeFetch(route?: Route): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const call: Call = {
      url,
      method: (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(),
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
    };
    calls.push(call);
    const path = decodeURIComponent(url.pathname).replace(/^\/api\/v4/, "");
    const custom = route?.(path, url, call);
    if (custom) return Promise.resolve(custom);
    return Promise.resolve(defaultRoute(path) ?? status(599));
  };
  return { fetch: impl, calls };
}

function defaultRoute(path: string): Response | undefined {
  if (path === `/projects/${PROJECT}`) return json(recordedProject());
  if (path === `/projects/${PROJECT}/issues`) return json(recordedIssues());
  const rel = new RegExp(`^/projects/${PROJECT}/issues/(\\d+)/related_merge_requests$`).exec(path);
  if (rel) {
    const iid = Number(rel[1]);
    return [21022, 21183, 22800].includes(iid) ? json(recordedRelated(iid)) : json([]);
  }
  if (new RegExp(`^/projects/${PROJECT}/issues/\\d+/notes$`).test(path))
    return json(syntheticNotes());
  return undefined;
}

// ---------------------------------------------------------------------------
// Logger capture
// ---------------------------------------------------------------------------

export interface LogLine {
  event: string;
  fields: Record<string, LogValue>;
}

export function captureLogger(): { logger: Logger; lines: LogLine[]; dump: () => string } {
  const lines: LogLine[] = [];
  const logger: Logger = (event, fields = {}) => {
    lines.push({ event, fields: { ...fields } });
  };
  return { logger, lines, dump: () => JSON.stringify(lines) };
}

export const noSleep = (): { sleep: (ms: number) => Promise<void>; waits: number[] } => {
  const waits: number[] = [];
  return {
    waits,
    sleep: (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    },
  };
};
