# report

Builds the `CoverageReport` for a change: check results, uncovered paths, and related past discussions.

Rules:
- Include a related document only if its `acl` allows the requesting user. When in doubt, show the title and link, not the text.
- The report explains each failure in terms of the invariant's `statement`, not just the test output.
