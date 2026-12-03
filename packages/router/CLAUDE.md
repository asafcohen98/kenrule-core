# router

Maps a diff to domains (CODEOWNERS plus the import graph) and selects the checks whose scope matches.

Output: ordered check ids plus the changed paths that no approved check covers.

Rules:
- Deterministic: no model calls. Same input, same output.
- Unknown ownership is reported as uncovered, never guessed.

`src/codeowners.ts`: GitLab CODEOWNERS parser and matcher (sections, exclusions, last match wins). Also used by `scripts/backtest/` to map files to domains at the buggy commit.
