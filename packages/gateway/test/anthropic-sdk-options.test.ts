import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicProvider,
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_ANTHROPIC_TIMEOUT_MS,
  createGatewayFromEnv,
} from "../src/index.js";
import type { ProviderRequest } from "../src/index.js";
import { blockNetwork, fakeFetch, jsonResponse, request } from "./helpers.js";

/**
 * The SDK is replaced by a fake that records its constructor options and answers
 * `messages.stream().finalMessage()` locally. No real client exists in this file,
 * so no request can be made.
 */
const sdk = vi.hoisted(() => {
  const ctorOptions: Record<string, unknown>[] = [];
  const streamCalls: unknown[] = [];
  class FakeAnthropic {
    messages = {
      stream: (params: unknown) => {
        streamCalls.push(params);
        return {
          finalMessage: () =>
            Promise.resolve({
              id: "msg_01FakeFixtureId",
              type: "message",
              role: "assistant",
              model: "claude-fixture-model",
              content: [{ type: "text", text: "[]", citations: null }],
              stop_reason: "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 3, output_tokens: 1 },
            }),
        };
      },
    };
    constructor(opts: Record<string, unknown>) {
      ctorOptions.push(opts);
    }
  }
  return { FakeAnthropic, ctorOptions, streamCalls };
});

vi.mock("@anthropic-ai/sdk", () => ({ default: sdk.FakeAnthropic, Anthropic: sdk.FakeAnthropic }));

blockNetwork();

/** Env vars the provider or SDK might read. Stubbed per test, restored after. */
const ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
];
const fakeKey = (tag: string) => ["fake", tag, "key", String(Date.now())].join("-");

const req = (): ProviderRequest => ({
  system: "s",
  user: '<data id="b">\nx\n</data id="b">',
  maxTokens: 16,
});

beforeEach(() => {
  sdk.ctorOptions.length = 0;
  sdk.streamCalls.length = 0;
  for (const k of ENV_KEYS) vi.stubEnv(k, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function onlyCtorOptions(): Record<string, unknown> {
  expect(sdk.ctorOptions).toHaveLength(1);
  return sdk.ctorOptions[0]!;
}

describe("AnthropicProvider: SDK client options", () => {
  it("builds the client lazily on first complete, once", async () => {
    const p = new AnthropicProvider("m", { apiKey: fakeKey("a") });
    expect(sdk.ctorOptions).toHaveLength(0);
    await p.complete(req());
    await p.complete(req());
    expect(sdk.ctorOptions).toHaveLength(1);
    expect(sdk.streamCalls).toHaveLength(2);
  });

  it("passes the key explicitly and turns logging and OpenTelemetry tracing off", async () => {
    const key = fakeKey("b");
    await new AnthropicProvider("m", { apiKey: key }).complete(req());
    const o = onlyCtorOptions();
    expect(o["apiKey"]).toBe(key);
    expect(o["logLevel"]).toBe("off");
    expect(o["openTelemetry"]).toBe(false);
  });

  it("takes the key from ANTHROPIC_API_KEY and still passes it explicitly", async () => {
    const key = fakeKey("c");
    vi.stubEnv("ANTHROPIC_API_KEY", key);
    await new AnthropicProvider("m").complete(req());
    expect(onlyCtorOptions()["apiKey"]).toBe(key);
  });

  it("passes DEFAULT_ANTHROPIC_BASE_URL explicitly when no base URL is configured", async () => {
    expect(DEFAULT_ANTHROPIC_BASE_URL).toBe("https://api.anthropic.com");
    await new AnthropicProvider("m", { apiKey: fakeKey("d") }).complete(req());
    expect(onlyCtorOptions()["baseURL"]).toBe(DEFAULT_ANTHROPIC_BASE_URL);
  });

  it("falls back to the default base URL when ANTHROPIC_BASE_URL is empty", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "");
    await new AnthropicProvider("m", { apiKey: fakeKey("e") }).complete(req());
    expect(onlyCtorOptions()["baseURL"]).toBe(DEFAULT_ANTHROPIC_BASE_URL);
  });

  it("passes an https ANTHROPIC_BASE_URL explicitly", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://llm-proxy.internal.example:8443");
    await new AnthropicProvider("m", { apiKey: fakeKey("f") }).complete(req());
    expect(String(onlyCtorOptions()["baseURL"])).toMatch(
      /^https:\/\/llm-proxy\.internal\.example:8443\/?$/,
    );
  });

  it("prefers the baseURL option over ANTHROPIC_BASE_URL", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://from-env.example");
    await new AnthropicProvider("m", {
      apiKey: fakeKey("g"),
      baseURL: "https://from-option.example",
    }).complete(req());
    expect(String(onlyCtorOptions()["baseURL"])).toMatch(/^https:\/\/from-option\.example\/?$/);
  });

  it("uses DEFAULT_ANTHROPIC_TIMEOUT_MS unless timeoutMs is given", async () => {
    await new AnthropicProvider("m", { apiKey: fakeKey("h") }).complete(req());
    await new AnthropicProvider("m", { apiKey: fakeKey("i"), timeoutMs: 1234 }).complete(req());
    expect(sdk.ctorOptions.map((o) => o["timeout"])).toEqual([DEFAULT_ANTHROPIC_TIMEOUT_MS, 1234]);
  });
});

describe("createGatewayFromEnv honours the passed env for the anthropic provider", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kenrule-gateway-sdkopts-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("uses env's ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL, not process.env's", async () => {
    // Presidio is reached through the (stubbed) global fetch; answer "no PII".
    const fetchFn = fakeFetch(() => jsonResponse([]));
    vi.stubGlobal("fetch", fetchFn);
    vi.stubEnv("ANTHROPIC_API_KEY", fakeKey("process"));
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://from-process-env.example");
    const envKey = fakeKey("passed");
    const gw = createGatewayFromEnv({
      MODEL_PROVIDER: "anthropic",
      PRESIDIO_URL: "http://presidio.internal:5002",
      KENRULE_AUDIT_LOG: join(dir, "audit.jsonl"),
      ANTHROPIC_API_KEY: envKey,
      ANTHROPIC_BASE_URL: "https://from-passed-env.example",
    });
    await gw.complete(request());
    const o = onlyCtorOptions();
    expect(o["apiKey"]).toBe(envKey);
    expect(String(o["baseURL"])).toMatch(/^https:\/\/from-passed-env\.example\/?$/);
    expect(o["openTelemetry"]).toBe(false);
    expect(o["logLevel"]).toBe("off");
    expect(
      fetchFn.calls.every((c) => new URL(c.url).origin === "http://presidio.internal:5002"),
    ).toBe(true);
  });

  it("builds with the default model and base URL when env sets neither", async () => {
    vi.stubGlobal(
      "fetch",
      fakeFetch(() => jsonResponse([])),
    );
    const gw = createGatewayFromEnv({
      MODEL_PROVIDER: "anthropic",
      PRESIDIO_URL: "http://presidio.internal:5002",
      KENRULE_AUDIT_LOG: join(dir, "audit.jsonl"),
      ANTHROPIC_API_KEY: fakeKey("j"),
    });
    await gw.complete(request());
    expect(onlyCtorOptions()["baseURL"]).toBe(DEFAULT_ANTHROPIC_BASE_URL);
    expect((sdk.streamCalls[0] as { model: string }).model).toBe(DEFAULT_ANTHROPIC_MODEL);
  });
});
