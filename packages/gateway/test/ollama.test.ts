import { describe, expect, it } from "vitest";
import { OllamaProvider, PresidioRedactor, createGateway } from "../src/index.js";
import {
  blockNetwork,
  bodyOf,
  fakeFetch,
  fakeSecrets,
  jsonResponse,
  memoryAudit,
} from "./helpers.js";

blockNetwork();

// Shape of Ollama's public /api/chat non-streaming response.
const OLLAMA_REPLY = {
  model: "llama3.1:8b",
  message: { role: "assistant", content: "candidate: refunds post a debit and a credit" },
  done: true,
  prompt_eval_count: 87,
  eval_count: 12,
};

describe("OllamaProvider", () => {
  it("sends system and user turns only to the configured base URL", async () => {
    const fetchFn = fakeFetch(() => jsonResponse(OLLAMA_REPLY));
    const p = new OllamaProvider({
      baseUrl: "http://ollama.internal:11434",
      model: "llama3.1:8b",
      fetch: fetchFn,
    });
    const res = await p.complete({ system: "SYS", user: "<data>x</data>", maxTokens: 77 });

    expect(fetchFn.calls).toHaveLength(1);
    expect(new URL(fetchFn.calls[0]!.url).origin).toBe("http://ollama.internal:11434");
    expect(bodyOf(fetchFn.calls[0])).toMatchObject({
      model: "llama3.1:8b",
      stream: false,
      messages: [
        { role: "system", content: "SYS" },
        { role: "user", content: "<data>x</data>" },
      ],
      options: { num_predict: 77 },
    });
    expect(res).toEqual({
      text: OLLAMA_REPLY.message.content,
      model: "llama3.1:8b",
      inputTokens: 87,
      outputTokens: 12,
    });
  });

  it("throws on non-2xx", async () => {
    const p = new OllamaProvider({
      baseUrl: "http://ollama.internal:11434",
      model: "m",
      fetch: fakeFetch(() => jsonResponse(OLLAMA_REPLY, 500)),
    });
    await expect(p.complete({ system: "s", user: "u", maxTokens: 1 })).rejects.toThrow();
  });

  it("throws when the response has no text", async () => {
    const p = new OllamaProvider({
      baseUrl: "http://ollama.internal:11434",
      model: "m",
      fetch: fakeFetch(() => jsonResponse({ done: true })),
    });
    await expect(p.complete({ system: "s", user: "u", maxTokens: 1 })).rejects.toThrow();
  });
});

describe("gateway end to end with Presidio and Ollama fakes", () => {
  it("contacts only the two configured hosts and sends no secret to either", async () => {
    const secret = fakeSecrets().find((s) => s.kind === "aws_access_key")!;
    const input = `Reported by Jane Roe. ${secret.text}`;
    const fetchFn = fakeFetch((call) => {
      const url = new URL(call.url);
      if (url.host === "presidio.internal:5002") {
        const { text } = bodyOf(call) as { text: string };
        const start = text.indexOf("Jane Roe");
        return jsonResponse([{ entity_type: "PERSON", start, end: start + 8, score: 0.9 }]);
      }
      return jsonResponse(OLLAMA_REPLY);
    });
    const audit = memoryAudit();
    const gateway = createGateway({
      provider: new OllamaProvider({
        baseUrl: "http://ollama.internal:11434",
        model: "llama3.1:8b",
        fetch: fetchFn,
      }),
      pii: new PresidioRedactor({ baseUrl: "http://presidio.internal:5002", fetch: fetchFn }),
      audit,
    });
    const res = await gateway.complete({
      purpose: "mine",
      system: "Find invariants.",
      untrustedInput: input,
      maxTokens: 256,
    });

    expect(res.text).toBe(OLLAMA_REPLY.message.content);
    expect(fetchFn.calls.map((c) => new URL(c.url).host)).toEqual([
      "presidio.internal:5002",
      "ollama.internal:11434",
    ]);
    for (const c of fetchFn.calls) expect(JSON.stringify(bodyOf(c))).not.toContain(secret.value);
    const ollamaBody = JSON.stringify(bodyOf(fetchFn.calls[1]));
    expect(ollamaBody).not.toContain("Jane Roe");
    expect(audit.entries[0]).toMatchObject({
      outcome: "ok",
      inputTokens: 87,
      outputTokens: 12,
      redactions: { secrets: 1, pii: 1 },
    });
  });
});
