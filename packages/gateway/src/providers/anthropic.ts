import Anthropic from "@anthropic-ai/sdk";
import type { Provider, ProviderRequest, ProviderResponse } from "../types.js";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
export const DEFAULT_ANTHROPIC_TIMEOUT_MS = 600_000;
export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";

/** The slice of the SDK client this provider uses; tests inject a fake. */
export interface AnthropicMessagesClient {
  messages: {
    stream(params: Anthropic.MessageCreateParamsNonStreaming): {
      finalMessage(): Promise<Anthropic.Message>;
    };
  };
}

export interface AnthropicProviderOptions {
  /** Injected client (tests). When absent, one is built on first call. */
  client?: AnthropicMessagesClient;
  /** Defaults to process.env.ANTHROPIC_API_KEY, injected at runtime by `op run`. */
  apiKey?: string;
  /** Defaults to process.env.ANTHROPIC_BASE_URL, else the SDK's default endpoint. Must be https. */
  baseURL?: string;
  timeoutMs?: number;
}

export class AnthropicRefusalError extends Error {
  override readonly name = "AnthropicRefusalError";
  constructor() {
    super("The model declined the request");
  }
}

export class AnthropicConfigError extends Error {
  override readonly name = "AnthropicConfigError";
}

/**
 * Cloud provider over the official SDK. Streams (requests can ask for up to
 * 64k output tokens) and returns the final text. Thinking is left at the
 * model default. The key is passed explicitly so the SDK never falls back to
 * credential files on disk; it is never logged or stored beyond the client.
 */
export class AnthropicProvider implements Provider {
  readonly name = "anthropic";
  readonly #opts: AnthropicProviderOptions;
  #client: AnthropicMessagesClient | undefined;

  constructor(
    readonly model: string = DEFAULT_ANTHROPIC_MODEL,
    opts: AnthropicProviderOptions = {},
  ) {
    this.#opts = opts;
    this.#client = opts.client;
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const msg = await this.#getClient()
      .messages.stream({
        model: this.model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: [{ role: "user", content: req.user }],
      })
      .finalMessage();

    if (msg.stop_reason === "refusal") throw new AnthropicRefusalError();

    const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return {
      text,
      model: msg.model,
      inputTokens: msg.usage.input_tokens,
      outputTokens: msg.usage.output_tokens,
    };
  }

  #getClient(): AnthropicMessagesClient {
    if (this.#client) return this.#client;
    const apiKey = this.#opts.apiKey || process.env["ANTHROPIC_API_KEY"];
    if (!apiKey) throw new AnthropicConfigError("ANTHROPIC_API_KEY is not set");
    // Resolve the endpoint here and always pass it, so the SDK never reads it from env itself.
    const baseURL =
      this.#opts.baseURL || process.env["ANTHROPIC_BASE_URL"] || DEFAULT_ANTHROPIC_BASE_URL;
    if (!URL.canParse(baseURL) || new URL(baseURL).protocol !== "https:") {
      throw new AnthropicConfigError("ANTHROPIC_BASE_URL must be an https URL");
    }
    this.#client = new Anthropic({
      apiKey,
      baseURL,
      timeout: this.#opts.timeoutMs ?? DEFAULT_ANTHROPIC_TIMEOUT_MS,
      maxRetries: 2,
      logLevel: "off",
      // No tracing: spans could carry prompt text to an exporter, and no trace headers are sent.
      openTelemetry: false,
      fetchOptions: { redirect: "error" },
    });
    return this.#client;
  }
}
