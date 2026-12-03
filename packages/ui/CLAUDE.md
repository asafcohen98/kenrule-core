# ui

Owner review UI: approve or reject candidate invariants, and view coverage reports.

Rules:
- Show the evidence (linked sources and their link method and confidence) next to every candidate.
- Approval records the owner's identity.
- The browser talks only to the registry API. No tokens or secrets in the client.
- Render source text as text, never as HTML.
