// Invented merge request descriptions shaped like GitLab's public merge request templates
// ("Revert To Resolve Incident" and the default "What does this MR do and why?").
// No real MR text: the reasons below are made up, the template scaffolding mirrors the
// public template's structure (HTML comments, check-list, quick actions).

/** The check-list and note from the revert template. It mentions "broken 'master'" on every revert. */
export const REVERT_CHECKLIST = `### Check-list

- [ ] Create an issue to reinstate the merge request and assign it to the author of the reverted merge request.
- [ ] If the revert is to resolve a ['broken master' incident](https://handbook.gitlab.com/handbook/engineering/workflow/#broken-master), please read through the [Responsibilities of the Broken 'Master' resolution DRI](https://handbook.gitlab.com/handbook/engineering/workflow/#responsibilities-of-the-resolution-dri)
- [ ] Add the appropriate labels **or** add \`/label ~"pipeline::expedited"\` to expedite the pipeline.

### Note

This MR will not need to run all specs and will be merged faster, as it is reverting a broken 'master' or a production incident.

<!-- Do not remove the labels below. -->
/label ~"pipeline::expedited" ~"master:broken" ~"severity::1"
`;

/** A revert MR built from the template, with `purpose` as the author's text. */
export function revertMR(purpose: string, opts: { reverts?: number } = {}): string {
  const head = opts.reverts === undefined ? "" : `This reverts merge request !${opts.reverts}\n\n`;
  return `${head}<!-- Use this description template for reverting a merge request to resolve an incident or a broken master. -->

## Purpose of Revert

<!-- Please link to the relevant incident and describe why this change is being reverted. -->

${purpose}

${REVERT_CHECKLIST}`;
}

/** A forward fix built from the default MR template. */
export function forwardFixMR(what: string): string {
  return `## What does this MR do and why?

<!-- Describe in detail what your merge request does and why. -->

${what}

## References

<!-- Please include cross links to any resources that are relevant to this MR. -->

## MR acceptance checklist

Evaluate this MR against the [MR acceptance checklist](https://docs.gitlab.com/development/code_review/#acceptance-checklist).
It helps you analyze changes to reduce risks in quality, performance, reliability, security, and maintainability.

/label ~"type::bug"
`;
}

/** One realistic, invented stated reason per class. */
export const REASONS = {
  user_rule: [
    "After this change, users with the Developer role could merge into protected branches through the API even when they are not allowed to merge. Reverting to restore the permission check.",
    "Replying to a diff discussion fails with an error, so reviewers cannot answer threads on changed lines.",
  ],
  build_ci: [
    "This broke the FOSS build: CE code now references an EE-only constant and every as-if-foss job on master is red.",
    "The new feature spec is flaky and fails on master in most pipelines. Reverting to get master green again.",
    "QA end-to-end tests are failing on staging canary since this was deployed, blocking the deployment pipeline.",
  ],
  performance: [
    "The new query on the merge request list causes statement timeouts and doubled database CPU on the primary. Reverting while we add an index.",
  ],
  ui: [
    "The approval widget is misaligned and overlaps the right sidebar on narrow screens. Visual regression only, reverting to fix the layout.",
  ],
  not_a_bug: [
    "This was picked into the wrong stable branch by the backport tooling; reverting the backport only.",
  ],
} as const;

/** More stated reasons, phrased the way GitLab revert MRs commonly are: [class, reason]. */
export const MORE_REASONS: ReadonlyArray<readonly [string, string]> = [
  [
    "user_rule",
    "Merging through the API returns 405 while a pipeline is running, so API users can no longer set merge when pipeline succeeds. Reverting until the merge service handles that state.",
  ],
  [
    "not_a_bug",
    "Product decided to keep the previous behavior for this milestone, so we are removing the change.",
  ],
  [
    "not_a_bug",
    "Product decided to keep the previous behavior for this milestone, so we are removing the change. Nothing is broken.",
  ],
  [
    "not_a_bug",
    "Dependent revert: the change this builds on is being reverted, so this one has to be reverted with it.",
  ],
];
