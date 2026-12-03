import type { ModelPurpose } from "@kenrule/shared";

/** What a provider receives. `user` is already redacted and wrapped in a data block. */
export interface ProviderRequest {
  system: string;
  user: string;
  maxTokens: number;
}

export interface ProviderResponse {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** A model backend. Only code in packages/gateway implements or calls this. */
export interface Provider {
  readonly name: string;
  readonly model: string;
  complete(req: ProviderRequest): Promise<ProviderResponse>;
}

export interface RedactionResult {
  text: string;
  /** Count of replaced spans, per kind. Never the replaced values. */
  counts: Record<string, number>;
}

export interface PiiRedactor {
  redact(text: string): Promise<RedactionResult>;
}

export type AuditOutcome = "ok" | "rejected" | "redaction_failed" | "provider_error";

/** Metadata only. Never prompt text, input text or output text. */
export interface AuditEntry {
  callId: string;
  at: string;
  /** "invalid" when the request was rejected before its purpose could be trusted. */
  purpose: ModelPurpose | "invalid";
  provider: string;
  model: string;
  outcome: AuditOutcome;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  redactions: { secrets: number; pii: number };
  /** Error class name only, never its message (messages can echo input). */
  errorType?: string;
}

export interface AuditSink {
  append(entry: AuditEntry): Promise<void>;
}
