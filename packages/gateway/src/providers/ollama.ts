import { withTrailingSlash } from "../redact/presidio.js";
import type { Provider, ProviderRequest, ProviderResponse } from "../types.js";

export interface OllamaOptions {
  /** From config (OLLAMA_URL). */
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

interface OllamaChatResponse {
  message?: { content?: unknown };
  prompt_eval_count?: unknown;
  eval_count?: unknown;
}

/** Local model through Ollama's /api/chat. */
export class OllamaProvider implements Provider {
  readonly name = "ollama";
  readonly model: string;
  readonly #url: URL;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(opts: OllamaOptions) {
    this.model = opts.model;
    this.#url = new URL("api/chat", withTrailingSlash(opts.baseUrl));
    if (this.#url.protocol !== "http:" && this.#url.protocol !== "https:") {
      throw new Error("OLLAMA_URL must be http or https");
    }
    this.#timeoutMs = opts.timeoutMs ?? 300_000;
    this.#fetch = opts.fetch ?? fetch;
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const res = await this.#fetch(this.#url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        options: { num_predict: req.maxTokens },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
    const body = (await res.json()) as OllamaChatResponse;
    if (typeof body.message?.content !== "string")
      throw new Error("Ollama response has no content");
    return {
      text: body.message.content,
      model: this.model,
      inputTokens: typeof body.prompt_eval_count === "number" ? body.prompt_eval_count : 0,
      outputTokens: typeof body.eval_count === "number" ? body.eval_count : 0,
    };
  }
}
