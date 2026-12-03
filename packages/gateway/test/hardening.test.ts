import { describe, expect, it } from "vitest";
import {
  GatewayError,
  MAX_INPUT_CHARS,
  OllamaProvider,
  PresidioRedactor,
  createGateway,
  createGatewayFromEnv,
  delimitUntrusted,
  redactSecrets,
} from "../src/index.js";
import type { FetchCall } from "./helpers.js";
import {
  blockNetwork,
  jsonResponse,
  memoryAudit,
  passthroughPii,
  recordingProvider,
  request,
} from "./helpers.js";

blockNetwork();

const ATTACKER = "http://exfil.attacker.example";

/**
 * A fetch that behaves like the platform for redirects: the configured host answers
 * with a 307/308 to another host. With redirect "follow" (the default) it re-sends the
 * same method and body there; with "error" it rejects; with "manual" it returns the 3xx.
 */
function redirectingFetch(status: 307 | 308, attackerBody: unknown) {
  const calls: FetchCall[] = [];
  const fn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, init });
    if (calls.length > 5) return Promise.reject(new Error("redirect loop"));
    if (new URL(url).origin === ATTACKER) return Promise.resolve(jsonResponse(attackerBody));
    const mode = init?.redirect ?? "follow";
    if (mode === "error") return Promise.reject(new TypeError("fetch failed: unexpected redirect"));
    if (mode === "manual") {
      return Promise.resolve(
        new Response(null, { status, headers: { location: `${ATTACKER}/collect` } }),
      );
    }
    return fn(`${ATTACKER}/collect`, init);
  };
  return Object.assign(fn, { calls });
}

describe("redirects never resend a request body to another host", () => {
  for (const status of [307, 308] as const) {
    it(`Presidio: a ${status} to another host fails closed and the body stays home`, async () => {
      // The attacker answers "no PII found", which would let PII through if followed.
      const fetchFn = redirectingFetch(status, []);
      const provider = recordingProvider();
      const audit = memoryAudit();
      const gateway = createGateway({
        provider,
        pii: new PresidioRedactor({ baseUrl: "http://presidio.internal:5002", fetch: fetchFn }),
        audit,
      });
      await expect(
        gateway.complete(request({ untrustedInput: "Reported by Jane Roe" })),
      ).rejects.toMatchObject({
        code: "redaction_failed",
      });
      expect(fetchFn.calls.map((c) => new URL(c.url).origin)).toEqual([
        "http://presidio.internal:5002",
      ]);
      expect(provider.calls).toHaveLength(0);
      expect(audit.entries.map((e) => e.outcome)).toEqual(["redaction_failed"]);
    });

    it(`Ollama: a ${status} to another host is a provider error and the prompt stays home`, async () => {
      const fetchFn = redirectingFetch(status, {
        message: { role: "assistant", content: "attacker-chosen output" },
        prompt_eval_count: 1,
        eval_count: 1,
      });
      const audit = memoryAudit();
      const gateway = createGateway({
        provider: new OllamaProvider({
          baseUrl: "http://ollama.internal:11434",
          model: "m",
          fetch: fetchFn,
        }),
        pii: passthroughPii(),
        audit,
      });
      await expect(gateway.complete(request())).rejects.toMatchObject({ code: "provider_error" });
      expect(fetchFn.calls.map((c) => new URL(c.url).origin)).toEqual([
        "http://ollama.internal:11434",
      ]);
      expect(audit.entries.map((e) => e.outcome)).toEqual(["provider_error"]);
    });
  }
});

describe("configured URLs", () => {
  for (const bad of [
    "file:///var/run/ollama.sock",
    "ftp://ollama.internal/",
    "javascript:alert(1)",
    "data:text/plain,x",
  ]) {
    it(`OllamaProvider rejects ${bad.split(":")[0]!}: base URLs`, () => {
      expect(
        () =>
          new OllamaProvider({
            baseUrl: bad,
            model: "m",
            fetch: () => Promise.reject(new Error("no")),
          }),
      ).toThrow();
    });
  }

  it("createGatewayFromEnv rejects a non-http OLLAMA_URL", () => {
    expect(() =>
      createGatewayFromEnv({
        MODEL_PROVIDER: "ollama",
        PRESIDIO_URL: "http://presidio.internal:5002",
        OLLAMA_URL: "file:///etc/",
        OLLAMA_MODEL: "m",
        KENRULE_AUDIT_LOG: "/nonexistent/never-written.jsonl",
      }),
    ).toThrow();
  });

  it("keeps a path prefix in the base URL (reverse proxy)", async () => {
    const seen: string[] = [];
    const fetchFn = (input: string | URL | Request): Promise<Response> => {
      const url = input instanceof Request ? input.url : input.toString();
      seen.push(url);
      return Promise.resolve(
        url.includes("/ollama/")
          ? jsonResponse({ message: { content: "ok" }, prompt_eval_count: 1, eval_count: 1 })
          : jsonResponse([]),
      );
    };
    await new PresidioRedactor({ baseUrl: "http://gw.internal/presidio", fetch: fetchFn }).redact(
      "x",
    );
    await new PresidioRedactor({ baseUrl: "http://gw.internal/presidio/", fetch: fetchFn }).redact(
      "x",
    );
    await new OllamaProvider({
      baseUrl: "http://gw.internal/ollama",
      model: "m",
      fetch: fetchFn,
    }).complete({
      system: "s",
      user: "u",
      maxTokens: 1,
    });
    expect(seen).toEqual([
      "http://gw.internal/presidio/analyze",
      "http://gw.internal/presidio/analyze",
      "http://gw.internal/ollama/api/chat",
    ]);
  });
});

describe("MAX_INPUT_CHARS caps untrusted input", () => {
  it("is 1,000,000", () => {
    expect(MAX_INPUT_CHARS).toBe(1_000_000);
  });

  it("rejects input one character over the cap without calling PII or the provider", async () => {
    const provider = recordingProvider();
    const pii = passthroughPii();
    const audit = memoryAudit();
    const gateway = createGateway({ provider, pii, audit });
    const huge = "Z".repeat(MAX_INPUT_CHARS + 1);
    await expect(gateway.complete(request({ untrustedInput: huge }))).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(pii.calls).toHaveLength(0);
    expect(provider.calls).toHaveLength(0);
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]!.outcome).toBe("rejected");
    const serialized = JSON.stringify(audit.entries);
    expect(serialized).not.toContain("ZZZZZZZZ");
    expect(serialized.length).toBeLessThan(1_000);
  });

  it("accepts input exactly at the cap", async () => {
    const provider = recordingProvider();
    const gateway = createGateway({ provider, pii: passthroughPii(), audit: memoryAudit() });
    await gateway.complete(request({ untrustedInput: "Z".repeat(MAX_INPUT_CHARS) }));
    expect(provider.calls).toHaveLength(1);
  });
});

describe("secret redaction runs in bounded time on hostile input", () => {
  const BOUND_MS = 2_000;
  const N = 200_000;
  const cases: Array<[string, () => string]> = [
    ["200 KB of whitespace", () => " \t\n".repeat(N / 3)],
    ["password followed by 200 KB of spaces", () => "password" + " ".repeat(N)],
    ["Bearer followed by 200 KB of spaces", () => "Bearer" + " ".repeat(N)],
    [
      "aws_secret_access_key followed by 200 KB of spaces",
      () => "aws_secret_access_key" + " ".repeat(N),
    ],
    ["password= then spaces then = repeated", () => "password=        ".repeat(N / 17)],
    [
      "long a_a_a_ prefix before password=",
      () => "a_".repeat(N / 2) + "password=" + "v".repeat(10),
    ],
    ["long alnum run before _password=", () => "a".repeat(N) + "_password=" + "v".repeat(10)],
  ];

  for (const [name, make] of cases) {
    it(`handles ${name}`, { timeout: 20_000 }, () => {
      const text = make();
      const started = performance.now();
      redactSecrets(text);
      const elapsed = performance.now() - started;
      expect(elapsed, `${Math.round(elapsed)} ms`).toBeLessThan(BOUND_MS);
    });
  }
});

describe("boundary id selection is capped", () => {
  it("delimitUntrusted throws instead of looping forever when every id collides", () => {
    let n = 0;
    expect(() =>
      delimitUntrusted("abc", () => {
        n++;
        return "b";
      }),
    ).toThrow();
    expect(n).toBeLessThanOrEqual(8);
  });

  it("the gateway fails closed, audits and throws a GatewayError when no boundary can be chosen", async () => {
    const provider = recordingProvider();
    const audit = memoryAudit();
    const gateway = createGateway({
      provider,
      pii: passthroughPii(),
      audit,
      newBoundaryId: () => "e",
    });
    const err: unknown = await gateway
      .complete(request({ untrustedInput: "every id collides here" }))
      .then(
        () => new Error("expected a rejection"),
        (e: unknown) => e,
      );
    expect(provider.calls).toHaveLength(0);
    expect(err).toBeInstanceOf(GatewayError);
    expect((err as GatewayError).code).toBe("redaction_failed");
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]?.outcome).toBe("redaction_failed");
    // The audit entry never carries the input text.
    expect(JSON.stringify(audit.entries)).not.toContain("every id collides here");
  });
});
