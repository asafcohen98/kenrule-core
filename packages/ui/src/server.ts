import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { RegistryError, type FileRegistry, type LinkLabelFile } from "@kenrule/registry";
import { reviewPage } from "./page.js";

export interface ReviewServerOptions {
  registry: FileRegistry;
  /** The link-labeling sample; omit to hide the links tab. */
  labels?: LinkLabelFile;
  /** The owner's identity, set by whoever starts the server. The browser never chooses it. */
  reviewer: string;
  /** 0 picks a free port. */
  port?: number;
}

export interface ReviewServer {
  server: Server;
  url: string;
  /**
   * Per-run secret. The page is served only at `${url}/?t=<token>` (printed at start, like
   * Jupyter), and every API call must send it, so neither another site nor another local
   * process that only knows the port can act as the reviewer.
   */
  token: string;
  close(): Promise<void>;
}

const MAX_BODY = 64 * 1024;
const HOST = "127.0.0.1";

/**
 * Starts the owner review page on 127.0.0.1. Defenses for a localhost server: only loopback,
 * Host must be this server (DNS rebinding), Origin (if sent) must be this server, every API call
 * carries the per-run token in a header (cross-site requests can't), and a strict CSP. Source
 * text is sent as JSON and rendered with textContent only.
 */
export async function startReviewServer(opts: ReviewServerOptions): Promise<ReviewServer> {
  if (!/^[\w.@:+-]{1,100}$/.test(opts.reviewer)) throw new Error("reviewer id is invalid");
  const token = randomBytes(24).toString("hex");
  let origin = "";
  const allowedHosts = new Set<string>();
  const allowedOrigins = new Set<string>();

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (!(e instanceof RegistryError))
        process.stderr.write(
          `review server error: ${e instanceof Error ? e.name : "unknown"} ${(e as NodeJS.ErrnoException).code ?? ""}\n`,
        );
      send(res, e instanceof RegistryError ? 400 : 500, {
        error: e instanceof RegistryError ? e.message : "internal error",
      });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<true> {
    if (!allowedHosts.has(req.headers.host ?? "")) return send(res, 421, { error: "bad host" });
    if (req.headers.origin !== undefined && !allowedOrigins.has(req.headers.origin))
      return send(res, 403, { error: "bad origin" });
    const url = new URL(req.url ?? "/", origin);

    if (req.method === "GET" && url.pathname === "/") {
      if (!tokenOk(url.searchParams.get("t") ?? undefined, token))
        return send(res, 403, { error: "open the URL printed when the server started" });
      const nonce = randomBytes(16).toString("base64");
      res.writeHead(200, {
        ...securityHeaders(),
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      });
      res.end(reviewPage({ nonce, token, reviewer: opts.reviewer, links: !!opts.labels }));
      return true;
    }
    if (!url.pathname.startsWith("/api/")) return send(res, 404, { error: "not found" });
    if (!tokenOk(req.headers["x-kenrule-token"], token))
      return send(res, 403, { error: "missing or bad token" });

    if (req.method === "GET" && url.pathname === "/api/candidates") {
      const out = [];
      for (const inv of await opts.registry.list())
        out.push({ invariant: inv, context: await opts.registry.context(inv.id) });
      return send(res, 200, { reviewer: opts.reviewer, candidates: out });
    }
    if (req.method === "POST" && url.pathname === "/api/review") {
      const b = await jsonBody(req);
      const inv = await opts.registry.review({
        id: str(b["id"]),
        decision: str(b["decision"]) as "approve" | "reject",
        reviewer: opts.reviewer,
        ...(typeof b["reason"] === "string" ? { reason: b["reason"] } : {}),
        ...(typeof b["statement"] === "string" ? { statement: b["statement"] } : {}),
        seconds: typeof b["seconds"] === "number" ? b["seconds"] : 0,
      });
      return send(res, 200, { invariant: inv });
    }
    if (opts.labels && req.method === "GET" && url.pathname === "/api/links")
      return send(res, 200, { labels: await opts.labels.list() });
    if (opts.labels && req.method === "POST" && url.pathname === "/api/links/confirm") {
      const b = await jsonBody(req);
      const entry = await opts.labels.confirm(
        typeof b["index"] === "number" ? b["index"] : -1,
        str(b["label"]) as "correct" | "wrong",
        opts.reviewer,
      );
      return send(res, 200, { label: entry });
    }
    return send(res, 404, { error: "not found" });
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, HOST, () => {
      resolve();
    });
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("server has no port");
  origin = `http://${HOST}:${String(addr.port)}`;
  allowedHosts.add(`${HOST}:${String(addr.port)}`);
  allowedHosts.add(`localhost:${String(addr.port)}`);
  for (const h of allowedHosts) allowedOrigins.add(`http://${h}`);
  return {
    server,
    url: origin,
    token,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((e) => {
          if (e) reject(e);
          else resolve();
        });
      }),
  };
}

function tokenOk(got: string | string[] | null | undefined, want: string): boolean {
  if (typeof got !== "string") return false;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const type = req.headers["content-type"] ?? "";
  if (!/^application\/json(?:;|$)/i.test(type))
    throw new RegistryError("content-type must be application/json");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RegistryError("body too large");
    chunks.push(chunk);
  }
  let data: unknown;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RegistryError("body is not JSON");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data))
    throw new RegistryError("body must be a JSON object");
  return data as Record<string, unknown>;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function securityHeaders(): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cache-control": "no-store",
  };
}

/** Sends a JSON reply. Returns true so handlers can `return send(...)`. */
function send(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, {
    ...securityHeaders(),
    "content-type": "application/json; charset=utf-8",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  });
  res.end(JSON.stringify(body));
  return true;
}
