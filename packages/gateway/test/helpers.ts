import { afterEach, beforeEach, expect, vi } from "vitest";
import type { ModelRequest } from "@kenrule/shared";
import type {
  AuditEntry,
  AuditSink,
  PiiRedactor,
  Provider,
  ProviderRequest,
  ProviderResponse,
  RedactionResult,
} from "../src/index.js";

/**
 * Fake credentials, assembled at runtime so no literal secret-looking string is in
 * the repo. `value` is the sensitive part that must never reach a provider.
 */
export interface FakeSecret {
  kind: string;
  /** How it appears in source text. */
  text: string;
  /** The sensitive substring that must be gone after redaction. */
  value: string;
}

export function fakeSecrets(): FakeSecret[] {
  const aws = "AK" + "IA" + "QX7Z2M4N6P8R0T2V";
  const ghp = "gh" + "p_" + "Ab3".repeat(12);
  const ghPat = "github" + "_pat_" + "11AAAA".repeat(8);
  const glpat = "gl" + "pat-" + "Zy9xW8vU7tS6rQ5pO4nM";
  const ant = "sk-" + "ant-" + "api03-" + "Kq7".repeat(14);
  const oai = "sk-" + "proj-" + "Lm4".repeat(14);
  const slack = "xo" + "xb-" + "1234567890-" + "0987654321-" + "AbCdEfGhIjKlMnOp";
  const keyBody = "MIIEowIBAAKCAQEA" + "q9Lw".repeat(16);
  const pem = [
    ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" "),
    keyBody,
    ["-----END", "RSA PRIVATE KEY-----"].join(" "),
  ].join("\n");
  const jwt =
    "ey" +
    "JhbGciOiJIUzI1NiJ9" +
    "." +
    "ey" +
    "JzdWIiOiIxMjM0NTY3ODkwIn0" +
    "." +
    "Sf1KxwRJ".repeat(5);
  const bearer = "tok" + "4f9a".repeat(8);
  const urlPass = "Tr0ub4dor" + "AndHorse";
  const pwd = "hunter2" + "Hunter2";
  const apiKey = "k3y" + "Value".repeat(4);
  return [
    { kind: "aws_access_key", text: `aws creds ${aws} leaked`, value: aws },
    { kind: "github_token", text: `export GH_TOKEN=${ghp}`, value: ghp },
    { kind: "github_pat", text: `token ${ghPat} here`, value: ghPat },
    { kind: "gitlab_token", text: `CI used ${glpat} for push`, value: glpat },
    { kind: "anthropic_key", text: `key: ${ant}`, value: ant },
    { kind: "openai_key", text: `OPENAI ${oai}`, value: oai },
    { kind: "slack_token", text: `bot ${slack} posts`, value: slack },
    { kind: "private_key", text: `pasted key:\n${pem}\nthanks`, value: keyBody },
    { kind: "jwt", text: `cookie session=${jwt}`, value: jwt },
    { kind: "bearer", text: `curl -H "Authorization: Bearer ${bearer}"`, value: bearer },
    {
      kind: "url_credentials",
      text: `git clone https://deploy:${urlPass}@gitlab.example.com/a/b.git`,
      value: urlPass,
    },
    { kind: "password_assignment", text: `password=${pwd} in staging`, value: pwd },
    { kind: "password_json", text: `{"password": "${pwd}"}`, value: pwd },
    { kind: "api_key_assignment", text: `api_key: ${apiKey}`, value: apiKey },
    {
      kind: "private_key_unterminated",
      text: `half a key:\n${pem.split("\n").slice(0, 2).join("\n")}`,
      value: keyBody,
    },
  ];
}

/**
 * Environment-variable style assignments seen in pasted .env files and CI logs.
 * KNOWN BUG: src/redact/secrets.ts does not redact these (`\b` does not match after `_`).
 */
export function envStyleSecrets(): FakeSecret[] {
  const v = "Val" + "ue" + "9x8y7z6w5";
  return ["DB_PASSWORD", "AWS_SECRET_ACCESS_KEY", "X_API_KEY", "GITLAB_PRIVATE_TOKEN"].map((name) => ({
    kind: name,
    text: `${name}=${v}`,
    value: v,
  }));
}

export interface RecordingProvider extends Provider {
  calls: ProviderRequest[];
}

export function recordingProvider(
  respond: (req: ProviderRequest) => Promise<ProviderResponse> | ProviderResponse = () => ({
    text: "MODEL-OUTPUT: ledger rows must net to zero per transfer",
    model: "fake-model-1",
    inputTokens: 123,
    outputTokens: 45,
  }),
): RecordingProvider {
  const calls: ProviderRequest[] = [];
  return {
    name: "fake",
    model: "fake-model-1",
    calls,
    async complete(req) {
      calls.push(req);
      return respond(req);
    },
  };
}

export interface MemoryAudit extends AuditSink {
  entries: AuditEntry[];
}

export function memoryAudit(fail = false): MemoryAudit {
  const entries: AuditEntry[] = [];
  return {
    entries,
    append(entry) {
      if (fail) return Promise.reject(new Error("disk full"));
      entries.push(entry);
      return Promise.resolve();
    },
  };
}

export interface RecordingPii extends PiiRedactor {
  calls: string[];
}

/** No-op PII redactor that records what it was given. */
export function passthroughPii(
  impl: (text: string) => Promise<RedactionResult> | RedactionResult = (text) => ({
    text,
    counts: {},
  }),
): RecordingPii {
  const calls: string[] = [];
  return {
    calls,
    async redact(text) {
      calls.push(text);
      return impl(text);
    },
  };
}

export function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    purpose: "mine",
    system: "You are the Kenrule miner. Propose candidate invariants as strict JSON.",
    // Paraphrased from the style of a public GitHub issue comment; no customer data.
    untrustedInput:
      "Regression: after the refactor in #4512 the refund path posts a credit without the matching debit, " +
      "so the ledger drifts. We had the same bug last spring.",
    maxTokens: 1024,
    ...overrides,
  };
}

/** Asserts that no window of `size` characters from `text` appears in `haystack`. */
export function expectNoSubstringOf(haystack: string, text: string, size = 12): void {
  const n = Math.min(size, text.length);
  for (let i = 0; i + n <= text.length; i++) {
    const window = text.slice(i, i + n);
    if (window.trim().length === 0) continue;
    expect(haystack, `leaked fragment ${JSON.stringify(window)}`).not.toContain(window);
  }
}

export type FetchCall = { url: string; init: RequestInit | undefined };

export function fakeFetch(
  respond: (call: FetchCall) => Promise<Response> | Response,
): typeof fetch & { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString();
    const call = { url, init };
    calls.push(call);
    return Promise.resolve(respond(call));
  };
  return Object.assign(fn, { calls });
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Any accidental use of the real global fetch fails the test: tests never touch the network. */
export function blockNetwork(): void {
  let n = 0;
  beforeEach(() => {
    n = 0;
    vi.stubGlobal("fetch", () => {
      n++;
      return Promise.reject(new Error("network is blocked in tests"));
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    expect(n, "a test called the real global fetch").toBe(0);
  });
}

export function bodyOf(call: FetchCall | undefined): unknown {
  const body = call?.init?.body;
  if (typeof body !== "string") throw new Error("expected a string request body");
  return JSON.parse(body) as unknown;
}
