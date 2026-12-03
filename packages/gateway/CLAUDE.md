# gateway

The only path to any model. POC providers: `anthropic` (API) and `ollama` (local), chosen by `MODEL_PROVIDER`.

Every call:

1. Redact secrets (regex) and PII (Presidio at `PRESIDIO_URL`) from `untrustedInput`.
2. Wrap it in a delimited data block after the trusted `system` instructions.
3. Append an audit entry: callId, purpose, model, token counts, redaction counts. Never the prompt or output text.

Rules:

- No other package imports a provider SDK.
- Fail closed: if redaction fails, don't call the model. Failing to choose a boundary id that isn't in the text counts as `redaction_failed`, and is audited and thrown as a `GatewayError`.

Changes here → `security-reviewer` before finishing.

Status (week 1): `ollama` provider over HTTP; `anthropic` provider is a placeholder until the SDK dependency is approved. Tests inject fake providers, PII redactors and fetch; nothing calls a model.
