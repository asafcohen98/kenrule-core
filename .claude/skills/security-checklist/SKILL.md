---
description: Security checklist for changes to connectors, the model gateway, the runner, the registry or deployment files. Use before finishing such a change, before a release, or when the user asks whether something is secure.
---

# Security checklist

Go through every item for the current diff (`git diff main...HEAD`). Report each as pass, fail or not relevant, with file and line for any failure.

**Secrets**
- [ ] No secrets in code, fixtures, logs or test output. Tokens only from environment variables.
- [ ] New config values are added to `.env.example` as `op://` references.

**Untrusted text**
- [ ] Source text reaches a model only through `packages/gateway`, inside a delimited data block.
- [ ] Model output can't change the registry or run code without owner approval.
- [ ] Source text is rendered as text in the UI, never as HTML.

**Connectors**
- [ ] Read-only scopes only, documented in SCOPES.md.
- [ ] Every document carries the source's ACL, and reports filter by it.
- [ ] URLs from source data are validated before fetching.

**Runner**
- [ ] No network, no credentials and no host environment in check containers.
- [ ] CPU, memory and time limits are set.

**Gateway**
- [ ] Redaction runs before every call and fails closed.
- [ ] Audit log has metadata only, never prompt or output text.

**Data and deployment**
- [ ] Nothing leaves the customer network except calls to the configured model and sources.
- [ ] No telemetry. Images are pinned before a customer delivery.
- [ ] Queries are parameterized. Migrations are reviewed by a human.
- [ ] New dependencies are justified and come from a known publisher.
