// Why a change was reverted or fixed, from the fix's own description. Only some classes are
// evidence that a business rule broke; build and CI reverts would invert the proof gate
// (see docs/revert-reasons.md). Rules are deterministic and ordered; manual labels in
// backtest/revert-reasons.yaml override them.

export const REASON_CLASSES = [
  "user_rule", // a user-facing rule broke: permissions, merge or API behavior, data
  "incident", // a production incident; its nature isn't stated in the fix
  "build_ci", // broken master, FOSS build, flaky tests, QA or staging only
  "performance",
  "ui", // visual or layout only
  "not_a_bug", // product decision, cleanup, backport mix-up, dependent revert
  "unstated", // the fix gives no reason
  "other",
] as const;
export type ReasonClass = (typeof REASON_CLASSES)[number];

export interface RevertReason {
  class: ReasonClass;
  source: "rule" | "manual";
  /** Which rule fired, or the manual note. */
  basis: string;
}

/** The author's stated reason: the "Purpose of revert" or "What does this MR do" section. */
export function extractPurpose(description: string): string {
  const text = description.replace(/<!--[\s\S]*?-->/g, "");
  const m =
    /##\s*(?:purpose of revert|what does this mr do[^\n]*)\n([\s\S]*?)(?:\n#{2,3}\s|$)/i.exec(text);
  return (m?.[1] ?? text.slice(0, 1500))
    .replace(/this reverts commit [0-9a-f]{7,40}[\s\S]*?\.(?:\s|$)/gi, " ")
    .replace(/revert\s+"[^"\n]*"/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const BOILERPLATE =
  /^(?:this (?:mr )?reverts?(?: merge request)?|reverts?|reverting(?: the mr)?)\s*(?:!\d+|https:\/\/\S+|commit [0-9a-f]+|\(commit [0-9a-f]+\))?[\s.,:;-]*$/i;

const RULES: ReadonlyArray<readonly [ReasonClass, string, RegExp]> = [
  [
    "build_ci",
    "broken master, FOSS, flaky or QA",
    /broken[ -]?master|master[ -]broken|\bfoss\b|flak(?:y|iness)|failing (?:specs?|tests?|jobs?)|(?:spec|test|pipeline|job) failures?|\bqa\b|gstg|smoke test|unblock (?:security\/)?master|migrations? fail|failed to apply|deploy(?:ment)? pipeline/i,
  ],
  ["incident", "links a production incident", /gl-infra\/production|\bincident\b|outage/i],
  [
    "not_a_bug",
    "temporary logging removed",
    /(?:added|temporary|remove[sd]?|the) logging|logging (?:functionality|to monitor)/i,
  ],
  [
    "performance",
    "performance or timeouts",
    /performance|time ?outs?|timing out|\bslow|latency|degradation|n\+1/i,
  ],
  [
    "ui",
    "visual or layout",
    /visual regression|popover|\bcss\b|layout|!\[image\]|blocks .* space/i,
  ],
  [
    "not_a_bug",
    "product decision or cleanup",
    /no longer need|holistic|product team|opted to|backport|depends on was reverted|it depends on|address a bug .* before|as an experiment|product decided|keep the previous behaviou?r|dependent revert|being reverted/i,
  ],
  [
    "user_rule",
    "describes broken behavior",
    /\bbug\b|errors?\b|regression|breaking change|security|permission|customers?|unable to|not able to|cannot|can't|\bbroke\b|(?<!nothing )\b(?:is|was|were|are) broken\b|incompatible|\bbreaks\b|\bfail(?:s|ed|ing)?\b|\breturns? (?:an? )?[45]\d\d\b|wrong|incorrect|large number of/i,
  ],
];

/** Words left once links, references and revert boilerplate are removed. */
function substantiveWords(purpose: string): number {
  return purpose
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[!#]\d+|\b[0-9a-f]{7,40}\b/gi, " ")
    .replace(
      /\b(?:this|mr|merge request|reverts?|reverting|commit|cf|reason|due to|the|to|of|only|merged as)\b/gi,
      " ",
    )
    .split(/[^A-Za-z]+/)
    .filter((w) => w.length > 1).length;
}

export function classifyReason(p: {
  description: string;
  /** The case came from an incident in the incident project. */
  fromIncident: boolean;
}): RevertReason {
  const purpose = extractPurpose(p.description);
  const thin = !p.fromIncident && substantiveWords(purpose) < 4;
  for (const [cls, basis, re] of RULES) {
    // Build and incident links count even with no prose; anything else needs a stated reason.
    if (thin && cls !== "build_ci" && cls !== "incident")
      return { class: "unstated", source: "rule", basis: "no reason beyond a link or reference" };
    if (cls === "incident" && !re.test(purpose) && p.fromIncident)
      return { class: "incident", source: "rule", basis: "case came from an incident" };
    if (re.test(purpose)) return { class: cls, source: "rule", basis };
  }
  if (p.fromIncident)
    return { class: "incident", source: "rule", basis: "case came from an incident" };
  if (purpose === "" || BOILERPLATE.test(purpose) || /^\S+$/.test(purpose))
    return { class: "unstated", source: "rule", basis: "no reason beyond a link or reference" };
  return { class: "other", source: "rule", basis: "no rule matched" };
}

/**
 * Refines an `incident` reason from the public incident issue (title and description):
 * a user-facing failure is `user_rule`, a deployment, migration or smoke-test failure is
 * `build_ci`. Anything else stays `incident`.
 */
export function classifyIncident(title: string, description: string): RevertReason {
  const text = `${title}\n${description.replace(/<!--[\s\S]*?-->/g, "")}`;
  if (
    /\b(?:users?|customers?)\b[^.\n]{0,80}\b(?:could not|cannot|can't|unable|not able|errors?|fail(?:ed|ing|s)?|rejected|don't see|do not see|doesn't show|not show(?:ing|n)?)\b|until (?:they |the page )?(?:reload|refresh)|rejected with|\b500 errors?\b|internal server error|\berrors? when\b/i.test(
      text,
    )
  )
    return {
      class: "user_rule",
      source: "rule",
      basis: "incident issue describes a user-facing failure",
    };
  if (/migrations? fail|\bsmoke\b|\bqa\b|canary|deploy(?:ment)? pipeline/i.test(text))
    return {
      class: "build_ci",
      source: "rule",
      basis: "incident issue describes a deployment or test failure",
    };
  return { class: "incident", source: "rule", basis: "incident issue does not say" };
}
