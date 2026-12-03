---
description: Adds a new read-only source connector (GitLab, GitHub, Slack, Jira, Confluence, incident tools) to packages/harvester. Use when the user asks to connect, ingest or pull data from a new source.
argument-hint: [source-name]
---

# Add a connector

1. Read `packages/harvester/CLAUDE.md` and the `Connector` and `SourceDocument` types in `packages/shared/src/contracts.ts`.
2. Write the minimum read-only scopes the source needs in `packages/harvester/src/<source>/SCOPES.md`, with a link to the source's API docs for each scope. If read-only isn't possible, stop and ask the human.
3. Implement `list({ since, until, cursor })` with pagination and rate-limit backoff.
4. Map each item to `SourceDocument`:
   - `refs`: commits, PRs, tickets and file paths mentioned explicitly in the text.
   - `acl`: the source's own visibility and principals. Never default to `public`.
5. Read the token from `process.env.<SOURCE>_TOKEN`. Add an `op://` reference for it to `.env.example`. Never log document text or tokens.
6. Validate any URL taken from source data before fetching it.
7. Tests: ask the `test-writer` subagent. Fixtures are recorded from public data under `test/fixtures/<source>/`. No live calls in tests.
8. Run the `security-reviewer` subagent before you report the work as done.

## Done when

- [ ] SCOPES.md lists only read scopes
- [ ] Every document has `acl` and `refs`
- [ ] No text or token appears in logs
- [ ] Tests pass with no network
- [ ] security-reviewer found nothing open
