import { randomUUID } from "node:crypto";
import type { ModelGateway, ModelPurpose, ModelRequest } from "@kenrule/shared";
import { delimitUntrusted } from "./delimit.js";
import { redactSecrets, total } from "./redact/secrets.js";
import type { AuditEntry, AuditSink, PiiRedactor, Provider } from "./types.js";

const PURPOSES: ReadonlySet<ModelPurpose> = new Set(["link", "mine", "compile"]);
export const MAX_TOKENS_CAP = 64_000;
/** Upper bound on untrusted input, in UTF-16 units (~250k tokens). Bigger inputs are chunked upstream. */
export const MAX_INPUT_CHARS = 1_000_000;

export class GatewayError extends Error {
  constructor(
    readonly code: "invalid_request" | "redaction_failed" | "provider_error" | "audit_failed",
    readonly callId: string,
  ) {
    super(`Model gateway: ${code} (call ${callId})`);
    this.name = "GatewayError";
  }
}

export interface GatewayDeps {
  provider: Provider;
  pii: PiiRedactor;
  audit: AuditSink;
  newCallId?: () => string;
  newBoundaryId?: () => string;
  now?: () => Date;
}

/**
 * The only path to a model. Every call: validate → redact secrets → redact PII →
 * wrap in a data block → call provider → audit (metadata only). Fails closed.
 */
export function createGateway(deps: GatewayDeps): ModelGateway {
  const newCallId = deps.newCallId ?? randomUUID;
  const now = deps.now ?? (() => new Date());

  return {
    async complete(req: ModelRequest) {
      const callId = newCallId();
      const started = now();
      const redactions = { secrets: 0, pii: 0 };
      const audit = async (
        outcome: AuditEntry["outcome"],
        extra: Partial<AuditEntry> = {},
      ): Promise<void> => {
        const entry: AuditEntry = {
          callId,
          at: started.toISOString(),
          purpose: PURPOSES.has(req.purpose) ? req.purpose : "invalid",
          provider: deps.provider.name,
          model: deps.provider.model,
          outcome,
          durationMs: now().getTime() - started.getTime(),
          redactions: { ...redactions },
          ...extra,
        };
        try {
          await deps.audit.append(entry);
        } catch {
          throw new GatewayError("audit_failed", callId);
        }
      };

      if (!isValid(req)) {
        await audit("rejected", { errorType: "InvalidRequest" });
        throw new GatewayError("invalid_request", callId);
      }

      let redacted: string;
      try {
        const s = redactSecrets(req.untrustedInput);
        redactions.secrets = total(s.counts);
        const p = await deps.pii.redact(s.text);
        redactions.pii = total(p.counts);
        // PII redaction may not reintroduce a secret; re-run the cheap pass on its output.
        const again = redactSecrets(p.text);
        redactions.secrets += total(again.counts);
        redacted = again.text;
      } catch (err) {
        await audit("redaction_failed", { errorType: errorType(err) });
        throw new GatewayError("redaction_failed", callId);
      }

      let block;
      try {
        block = delimitUntrusted(redacted, deps.newBoundaryId);
      } catch (err) {
        // No boundary id absent from the text could be chosen; fail closed like redaction.
        await audit("redaction_failed", { errorType: errorType(err) });
        throw new GatewayError("redaction_failed", callId);
      }
      let result;
      try {
        result = await deps.provider.complete({
          system: `${req.system}\n\n${block.systemNote}`,
          user: block.user,
          maxTokens: req.maxTokens,
        });
      } catch (err) {
        await audit("provider_error", { errorType: errorType(err) });
        throw new GatewayError("provider_error", callId);
      }

      // Output is returned only after the audit entry is written.
      await audit("ok", { inputTokens: result.inputTokens, outputTokens: result.outputTokens });
      return { text: result.text, callId };
    },
  };
}

function isValid(req: ModelRequest): boolean {
  return (
    PURPOSES.has(req.purpose) &&
    typeof req.system === "string" &&
    req.system.trim().length > 0 &&
    typeof req.untrustedInput === "string" &&
    req.untrustedInput.length <= MAX_INPUT_CHARS &&
    Number.isInteger(req.maxTokens) &&
    req.maxTokens > 0 &&
    req.maxTokens <= MAX_TOKENS_CAP
  );
}

function errorType(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}
