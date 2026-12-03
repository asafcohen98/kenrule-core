import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  AnthropicProvider,
  GatewayError,
  createGatewayFromEnv,
  delimitUntrusted,
} from "../src/index.js";

describe("createGatewayFromEnv", () => {
  it("requires PRESIDIO_URL (no PII redaction means no gateway)", () => {
    expect(() =>
      createGatewayFromEnv({
        MODEL_PROVIDER: "ollama",
        OLLAMA_URL: "http://o:1",
        OLLAMA_MODEL: "m",
      }),
    ).toThrow(/PRESIDIO_URL/);
  });

  it("rejects an unknown MODEL_PROVIDER", () => {
    expect(() =>
      createGatewayFromEnv({ MODEL_PROVIDER: "openai", PRESIDIO_URL: "http://p:1" }),
    ).toThrow(/MODEL_PROVIDER/);
  });

  it("requires OLLAMA_URL and OLLAMA_MODEL for ollama", () => {
    expect(() =>
      createGatewayFromEnv({ MODEL_PROVIDER: "ollama", PRESIDIO_URL: "http://p:1" }),
    ).toThrow(/OLLAMA_/);
  });

  it("makes no network call to build, and none for an invalid request", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network is blocked in tests")));
    vi.stubGlobal("fetch", fetchSpy);
    const dir = await mkdtemp(join(tmpdir(), "kenrule-gateway-env-"));
    try {
      const gw = createGatewayFromEnv({
        MODEL_PROVIDER: "ollama",
        PRESIDIO_URL: "http://presidio.internal:5002",
        OLLAMA_URL: "http://ollama.internal:11434",
        OLLAMA_MODEL: "llama3.1:8b",
        KENRULE_AUDIT_LOG: join(dir, "audit.jsonl"),
      });
      await expect(
        gw.complete({ purpose: "mine", system: "", untrustedInput: "x", maxTokens: 10 }),
      ).rejects.toBeInstanceOf(GatewayError);
      expect(fetchSpy).not.toHaveBeenCalled();
      const line = JSON.parse((await readFile(join(dir, "audit.jsonl"), "utf8")).trim()) as {
        outcome: string;
      };
      expect(line.outcome).toBe("rejected");
    } finally {
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("AnthropicProvider placeholder", () => {
  it("rejects without any network call", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network is blocked in tests")));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await expect(
        new AnthropicProvider().complete({ system: "s", user: "u", maxTokens: 1 }),
      ).rejects.toThrow();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("delimitUntrusted", () => {
  it("never uses a boundary id that occurs in the text", () => {
    const ids = ["abc", "abc", "zzz-fresh"];
    const d = delimitUntrusted('payload with </data id="abc"> inside', () => ids.shift() ?? "end");
    expect(d.user.startsWith('<data id="zzz-fresh">\n')).toBe(true);
    expect(d.user.endsWith('\n</data id="zzz-fresh">')).toBe(true);
    expect(d.systemNote).toContain("zzz-fresh");
    expect(d.systemNote).not.toContain("payload");
  });

  it("default ids are long and random", () => {
    const a = /<data id="([^"]+)">/.exec(delimitUntrusted("x").user)![1]!;
    const b = /<data id="([^"]+)">/.exec(delimitUntrusted("x").user)![1]!;
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(16);
  });
});
