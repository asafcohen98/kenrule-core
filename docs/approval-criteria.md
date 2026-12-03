# Approval criteria for candidate invariants

Written before any mining, so the criteria can't drift to fit what the miner happens to produce. The owner (you, in week 2) applies them to every candidate in the review UI. Approve only if **all five** hold; otherwise reject, picking the first criterion that fails as the reason.

1. **A business rule, not an implementation detail.** It states what must or must never be true for users, data or permissions ("an MR with unresolved threads can't be merged when the project requires resolution"), not how the code does it ("`MergeCheckService` calls `mergeable?`").
2. **Checkable.** A unit, property, integration or static check could decide pass or fail for a given commit without a human. Vague goals ("merging should be safe") fail.
3. **Scoped.** It names the domain behavior it governs, and its scope paths are plausible: the check would run when those paths change.
4. **Supported by the evidence.** The linked case, diff or text actually shows this rule mattering: it was broken, or nearly broken. A plausible rule the evidence doesn't show fails, however true it is.
5. **Still intended.** As far as you can tell, the product still wants this behavior. A rule the team later changed on purpose fails.

Then two more judgments, which don't block approval:

- **Duplicate:** if it says the same as an approved invariant, reject it as `duplicate`, naming that invariant, or approve one merged wording.
- **Edit:** if the rule is right but badly worded or scoped, edit and approve. The UI records that it was edited, so we can measure how much the miner's own wording was usable.

Reject reasons recorded: `implementation_detail`, `not_checkable`, `bad_scope`, `not_supported`, `no_longer_intended`, `duplicate`.

What gets measured: approval rate, edit rate, the reject reason mix, and the seconds per decision. Hypothesis 1 passes at 15 to 25 approved invariants for the domain (`docs/poc-plan.md`).
