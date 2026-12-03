import type { Provider, ProviderRequest, ProviderResponse } from "../types.js";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

/**
 * Placeholder for the cloud provider. Week 1 makes no real model calls; wiring it
 * (through the official SDK, pending approval of the dependency) is a later step.
 * The key is read from ANTHROPIC_API_KEY by the SDK at call time, never stored here.
 */
export class AnthropicProvider implements Provider {
  readonly name = "anthropic";
  constructor(readonly model: string = DEFAULT_ANTHROPIC_MODEL) {}

  complete(_req: ProviderRequest): Promise<ProviderResponse> {
    return Promise.reject(new Error("Anthropic provider is not wired yet"));
  }
}
