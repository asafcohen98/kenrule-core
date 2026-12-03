# gateway

The only path to any model. POC providers: `anthropic` (API) and `ollama` (local), chosen by `MODEL_PROVIDER`.

Every call:
1. Redact secrets (regex) and PII (Presidio at `PRESIDIO_URL`) from `untrustedInput`.
2. Wrap it in a delimited data block after the trusted `system` instructions.
3. Append an audit entry: callId, purpose, model, token counts, redaction counts. Never the prompt or output text.

Rules:
- No other package imports a provider SDK.
- Fail closed: if redaction fails, don't call the model.

Changes here → `security-reviewer` before finishing.
