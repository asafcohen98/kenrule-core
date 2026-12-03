# gateway

The only path to any model. POC providers: `anthropic` (API) and `ollama` (local), chosen by `MODEL_PROVIDER`.

Every call:

1. Redact secrets (regex) and PII (Presidio at `PRESIDIO_URL`) from `untrustedInput`.
2. Wrap it in a delimited data block after the trusted `system` instructions.
3. Append an audit entry: callId, purpose, model, token counts, redaction counts. Never the prompt or output text.

Rules:

- No other package imports a provider SDK.
- Fail closed: if redaction fails, don't call the model. Failing to choose a boundary id that isn't in the text counts as `redaction_failed`, and is audited and thrown as a `GatewayError`.

Deployment: don't set `ANTHROPIC_CUSTOM_HEADERS` or `ANTHROPIC_OPEN_TELEMETRY*` in the gateway's environment; the SDK reads the first itself.

Changes here → `security-reviewer` before finishing.

Status: `ollama` provider over HTTP; `anthropic` provider over the official SDK (`@anthropic-ai/sdk`, approved), streaming, key passed explicitly from `ANTHROPIC_API_KEY` (no credential-file fallback), optional https-only `ANTHROPIC_BASE_URL`, SDK logging and OpenTelemetry tracing off, redirects refused, the base URL always resolved and passed explicitly, a refusal stop reason throws. Tests inject fake providers, PII redactors and fetch; nothing calls a model.
