import { silentLogger, type Logger } from "../log.js";

export const GITLAB_ORIGIN = "https://gitlab.com";

export interface GitLabClientOptions {
  /** Defaults to process.env.GITLAB_TOKEN. Optional: public projects need no token. */
  token?: string | undefined;
  fetch?: typeof fetch;
  logger?: Logger;
  maxRetries?: number;
  /** Injected in tests to skip real waiting. */
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export interface Page<T> {
  items: T[];
  nextPage?: number;
}

export class GitLabHttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`GitLab API returned HTTP ${status} for ${path}`);
    this.name = "GitLabHttpError";
  }
}

/**
 * Read-only GitLab REST v4 client. Only issues GET requests, only to gitlab.com.
 * Never logs response bodies or the token.
 */
export class GitLabClient {
  readonly #token: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #log: Logger;
  readonly #maxRetries: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #timeoutMs: number;

  constructor(opts: GitLabClientOptions = {}) {
    this.#token = ("token" in opts ? opts.token : process.env["GITLAB_TOKEN"]) || undefined;
    this.#fetch = opts.fetch ?? fetch;
    this.#log = opts.logger ?? silentLogger;
    this.#maxRetries = opts.maxRetries ?? 5;
    this.#sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#timeoutMs = opts.timeoutMs ?? 30_000;
  }

  /** True when a token is configured. Never exposes the token itself. */
  get authenticated(): boolean {
    return this.#token !== undefined;
  }

  /** GET a JSON resource under /api/v4. `path` is built by our code, never taken from source data. */
  async get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
    const { body } = await this.#request(path, query);
    return (await body.json()) as T;
  }

  /** GET a raw (non-JSON) resource, such as a file at a commit. */
  async getText(path: string, query: Record<string, string | number | undefined> = {}): Promise<string> {
    const { body } = await this.#request(path, query);
    return body.text();
  }

  /** GET one page of a paginated list. */
  async getPage<T>(
    path: string,
    query: Record<string, string | number | undefined>,
  ): Promise<Page<T>> {
    const { body } = await this.#request(path, query);
    const items = (await body.json()) as T[];
    const next = Number.parseInt(body.headers.get("x-next-page") ?? "", 10);
    return Number.isInteger(next) && next > 0 ? { items, nextPage: next } : { items };
  }

  /** Returns null on 404 instead of throwing (commits or files that don't exist). */
  async tryGet<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T | null> {
    try {
      return await this.get<T>(path, query);
    } catch (err) {
      if (err instanceof GitLabHttpError && err.status === 404) return null;
      throw err;
    }
  }

  async tryGetText(path: string, query: Record<string, string | number | undefined> = {}): Promise<string | null> {
    try {
      return await this.getText(path, query);
    } catch (err) {
      if (err instanceof GitLabHttpError && err.status === 404) return null;
      throw err;
    }
  }

  async #request(
    path: string,
    query: Record<string, string | number | undefined>,
  ): Promise<{ body: Response }> {
    const url = buildApiUrl(path, query);
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.#token) headers["private-token"] = this.#token;

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.#fetch(url, {
          method: "GET",
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(this.#timeoutMs),
        });
      } catch (err) {
        if (attempt >= this.#maxRetries) throw err;
        const wait = backoffMs(attempt);
        this.#log("gitlab.retry", { path: url.pathname, reason: "network", attempt, waitMs: wait });
        await this.#sleep(wait);
        continue;
      }
      if (res.ok) return { body: res };
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= this.#maxRetries) {
        await res.body?.cancel();
        this.#log("gitlab.error", { path: url.pathname, status: res.status });
        throw new GitLabHttpError(res.status, url.pathname);
      }
      const wait = retryAfterMs(res.headers) ?? backoffMs(attempt);
      await res.body?.cancel();
      this.#log("gitlab.retry", { path: url.pathname, status: res.status, attempt, waitMs: wait });
      await this.#sleep(wait);
    }
  }
}

export function buildApiUrl(path: string, query: Record<string, string | number | undefined>): URL {
  if (!path.startsWith("/") || path.includes("..") || path.includes("//")) {
    throw new Error("GitLab API path must be absolute and normalized");
  }
  const url = new URL(`/api/v4${path}`, GITLAB_ORIGIN);
  for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
  assertGitLabUrl(url);
  return url;
}

/**
 * SSRF guard for any URL that comes from source data (or that we build): https,
 * gitlab.com only, default port, no credentials.
 */
export function assertGitLabUrl(input: string | URL): URL {
  const url = new URL(input);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "gitlab.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error("Refusing to fetch a URL outside https://gitlab.com");
  }
  return url;
}

export function projectPath(project: string): string {
  if (
    !/^[\w.-]+(?:\/[\w.-]+)+$/.test(project) ||
    project.split("/").some((seg) => seg === "." || seg === "..")
  ) {
    throw new Error("Invalid GitLab project path");
  }
  return `/projects/${encodeURIComponent(project)}`;
}

function retryAfterMs(h: Headers): number | undefined {
  const ra = h.get("retry-after");
  if (ra && /^\d+$/.test(ra)) return Math.min(Number(ra) * 1000, 120_000);
  if (ra) {
    const at = Date.parse(ra);
    if (!Number.isNaN(at)) return Math.min(Math.max(at - Date.now(), 0), 120_000);
  }
  const reset = h.get("ratelimit-reset");
  if (reset && /^\d+$/.test(reset)) {
    const ms = Number(reset) * 1000 - Date.now();
    if (ms > 0) return Math.min(ms, 120_000);
  }
  return undefined;
}

function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 60_000) + Math.floor(Math.random() * 250);
}
