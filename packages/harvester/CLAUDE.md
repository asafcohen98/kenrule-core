# harvester

Read-only connectors that turn sources into `SourceDocument[]` (see `packages/shared`).

Rules:

- Read-only scopes only. Each connector documents its scopes in `src/<source>/SCOPES.md`. If a source can't be read with read-only scopes, stop and ask.
- Attach `acl` from the source's own permissions to every document. GitLab: see the ACL mapping in `src/gitlab/SCOPES.md`. With a token, `public` needs `issues_access_level: enabled`.
- Fill `refs` (commits, PRs, tickets, files) from explicit references in the text.
- Tokens come from `process.env.<SOURCE>_TOKEN`. Never log document text or tokens: log ids and counts only.
- No model calls here.
- Validate any URL that comes from source data before fetching it (SSRF).

Tests: recorded public fixtures under `test/fixtures/<source>/`, no live network calls.
New source → `/add-connector`. Changes here → `security-reviewer` before finishing.

GitLab (`src/gitlab/`): `GitLabClient` (GET only, gitlab.com only, backoff) and `GitLabIncidentConnector`. Unauthenticated, gitlab.com serves issue descriptions and `related_merge_requests`, but not comments (notes API returns 401); comments are added only when `GITLAB_TOKEN` (read_api) is set.
