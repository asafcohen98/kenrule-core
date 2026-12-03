# ui

Owner review UI: approve or reject candidate invariants, and view coverage reports.

Rules:

- Show the evidence (linked sources and their link method and confidence) next to every candidate.
- Approval records the owner's identity.
- The browser talks only to the registry API. No tokens or secrets in the client, except the per-run anti-CSRF token the server puts in the page (it grants nothing outside this server).
- Render source text as text, never as HTML.

POC (`src/server.ts`, `src/page.ts`): `node packages/ui/dist/main.js --reviewer <id>` serves one page on 127.0.0.1 with `node:http`, no framework. The reviewer id is set at start, never by the browser. Defenses: loopback only, the page only at the printed one-time URL (`?t=<token>`, like Jupyter), Host and Origin checks, the token header on every API call, buttons disabled while a request runs, strict CSP with nonces, JSON bodies only (64 KB cap). Decisions go through `FileRegistry.review`.
