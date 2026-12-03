import { FileAuditSink } from "./audit.js";
import { createGateway } from "./gateway.js";
import { AnthropicProvider } from "./providers/anthropic.js";
import { OllamaProvider } from "./providers/ollama.js";
import { PresidioRedactor } from "./redact/presidio.js";
import type { Provider } from "./types.js";

/** Builds the gateway from environment config. Reads no secret values itself. */
export function createGatewayFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const presidio = required(env, "PRESIDIO_URL");
  return createGateway({
    provider: providerFromEnv(env),
    pii: new PresidioRedactor({ baseUrl: presidio }),
    audit: new FileAuditSink(env["KENRULE_AUDIT_LOG"] ?? "data/audit/gateway.jsonl"),
  });
}

function providerFromEnv(env: NodeJS.ProcessEnv): Provider {
  const kind = required(env, "MODEL_PROVIDER");
  switch (kind) {
    case "anthropic":
      return new AnthropicProvider(env["ANTHROPIC_MODEL"] || undefined, {
        ...(env["ANTHROPIC_API_KEY"] ? { apiKey: env["ANTHROPIC_API_KEY"] } : {}),
        ...(env["ANTHROPIC_BASE_URL"] ? { baseURL: env["ANTHROPIC_BASE_URL"] } : {}),
      });
    case "ollama":
      return new OllamaProvider({
        baseUrl: required(env, "OLLAMA_URL"),
        model: required(env, "OLLAMA_MODEL"),
      });
    default:
      throw new Error(`Unknown MODEL_PROVIDER "${kind}" (expected anthropic or ollama)`);
  }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}
