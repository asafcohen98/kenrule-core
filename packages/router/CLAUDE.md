# router

Maps a diff to domains (CODEOWNERS plus the import graph) and selects the checks whose scope matches.

Output: ordered check ids plus the changed paths that no approved check covers.

Rules:
- Deterministic: no model calls. Same input, same output.
- Unknown ownership is reported as uncovered, never guessed.
