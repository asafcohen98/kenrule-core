# Third-party skills

Copied from https://github.com/mattpocock/skills at commit `793bb190af8077b579b3d0e1b6dcfc5f41c21f6f` (2026-12-03), MIT License, Copyright (c) 2026 Matt Pocock. Each one was read in full before it was added. The `agents/openai.yaml` files were left out.

| Skill                | Source path                            | Local change                                                                              |
| -------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `diagnosing-bugs`    | skills/engineering/diagnosing-bugs     | Note in Phase 5: regression tests come from `test-writer`                                 |
| `codebase-design`    | skills/engineering/codebase-design     | none                                                                                      |
| `domain-modeling`    | skills/engineering/domain-modeling     | Note at the top: keep this repo's ADR layout, and supersede ADRs instead of deleting them |
| `grill-with-docs`    | skills/engineering/grill-with-docs     | none (calls `grilling` and `domain-modeling`)                                             |
| `grilling`           | skills/productivity/grilling           | none                                                                                      |
| `handoff`            | skills/productivity/handoff            | none                                                                                      |
| `writing-for-agents` | skills/productivity/writing-for-agents | none                                                                                      |

Left out on purpose:

- `tdd`: conflicts with rule 8 (tests come from `test-writer`).
- `code-review`: clashes with the built-in `/code-review`.
- `to-spec`, `to-tickets`, `triage`, `wayfinder`, `setup-matt-pocock-skills`: they publish to an issue tracker.
- `git-guardrails-claude-code`, `setup-pre-commit`: they would change protected hooks or add Husky.

To update, diff against a new upstream commit and re-read every changed file before copying it.

## MIT License

Copyright (c) 2026 Matt Pocock

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
