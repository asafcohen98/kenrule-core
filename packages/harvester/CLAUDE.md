# harvester

Read-only connectors that turn sources into `SourceDocument[]` (see `packages/shared`).

Rules:
- Read-only scopes only. Each connector documents its scopes in `src/<source>/SCOPES.md`. If a source can't be read with read-only scopes, stop and ask.
- Attach `acl` from the source's own permissions to every document.
- Fill `refs` (commits, PRs, tickets, files) from explicit references in the text.
- Tokens come from `process.env.<SOURCE>_TOKEN`. Never log document text or tokens: log ids and counts only.
- No model calls here.
- Validate any URL that comes from source data before fetching it (SSRF).

Tests: recorded public fixtures under `test/fixtures/<source>/`, no live network calls.
New source → `/add-connector`. Changes here → `security-reviewer` before finishing.
