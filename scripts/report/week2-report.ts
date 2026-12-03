// Week-2 results from the owner's decisions: link precision per method, candidates, approval and
// edit rates, reject reasons, seconds per decision, and hypothesis 5 by ablation.
//
//   node scripts/report/week2-report.ts [--registry registry] [--arms mining/<run>/arms.json]
//
// Reads only the registry, the review log and the confirmed link labels; unconfirmed labels and
// undecided candidates are reported as pending, never counted. Writes reports/week2.md.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { precisionByMethod, type LabeledLink } from "../../packages/linker/dist/index.js";
import { FileRegistry } from "../../packages/registry/dist/index.js";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const H1_RANGE = [15, 25] as const; // approved invariants for the domain (docs/poc-plan.md)
const LINK_TARGET = 0.8;

const { values } = parseArgs({
  options: {
    registry: { type: "string", default: join(ROOT, "registry") },
    labels: {
      type: "string",
      default: join(ROOT, "packages/linker/test/fixtures/labeled-links.json"),
    },
    arms: { type: "string" },
    out: { type: "string", default: join(ROOT, "reports/week2.md") },
  },
});

const registry = new FileRegistry({ dir: resolve(values.registry) });
const invariants = await registry.list();
const reviews = await registry.reviews();
const labels = JSON.parse(await readFile(resolve(values.labels), "utf8")) as LabeledLink[];
const arms = values.arms
  ? (JSON.parse(await readFile(resolve(values.arms), "utf8")) as Record<
      string,
      { case: string; arm: string }
    >)
  : null;

const pct = (n: number, d: number): string => (d ? `${String(Math.round((100 * n) / d))}%` : "–");
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? null) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
};

const lines: string[] = [
  "# Week 2 results",
  "",
  `Generated ${new Date().toISOString().slice(0, 10)} by \`scripts/report/week2-report.ts\` from the owner's decisions. Pending items are not counted.`,
  "",
  "## Linking precision (confirmed labels only)",
  "",
  "| Method | Confirmed | Correct | Precision | Target |",
  "| ------ | --------- | ------- | --------- | ------ |",
];
const prec = precisionByMethod(labels);
for (const [method, p] of Object.entries(prec))
  lines.push(
    `| ${method} | ${String(p.confirmed)} | ${String(p.correct)} | ${p.precision === null ? "pending" : pct(p.correct, p.confirmed)} | ${String(LINK_TARGET * 100)}% |`,
  );
const flipped = labels.filter((l) => l.confirmed !== null && l.confirmed !== l.proposed).length;
const confirmed = labels.filter((l) => l.confirmed !== null).length;
lines.push(
  "",
  `${String(confirmed)} of ${String(labels.length)} labels confirmed; the owner flipped ${String(flipped)} of Claude's proposals.`,
  "",
);

// Latest review per invariant (there is one per invariant; the registry refuses a second).
const byId = new Map(reviews.map((r) => [r.id, r]));
const decided = invariants.filter((i) => i.status === "approved" || i.status === "rejected");
const approved = invariants.filter((i) => i.status === "approved");
const edited = approved.filter((i) => byId.get(i.id)?.edited === true);
const reasons = new Map<string, number>();
for (const i of invariants.filter((x) => x.status === "rejected")) {
  const r = (byId.get(i.id)?.reason ?? "unknown").split(":")[0] ?? "unknown";
  reasons.set(r, (reasons.get(r) ?? 0) + 1);
}
const secs = median(decided.map((i) => byId.get(i.id)?.seconds ?? 0));

lines.push(
  "## Candidates",
  "",
  `- Candidates: ${String(invariants.length)}; decided ${String(decided.length)}, pending ${String(invariants.length - decided.length)}`,
  `- Approved: ${String(approved.length)} (${pct(approved.length, decided.length)} of decided); edited before approval: ${String(edited.length)} (${pct(edited.length, approved.length)})`,
  `- Median seconds per decision: ${secs === null ? "–" : String(Math.round(secs))}`,
  `- Reject reasons: ${reasons.size ? [...reasons].map(([k, v]) => `${k} ${String(v)}`).join(", ") : "none"}`,
  "",
  `**Hypothesis 1** (${String(H1_RANGE[0])}–${String(H1_RANGE[1])} approved invariants for the domain): ${String(approved.length)} approved, ${approved.length >= H1_RANGE[0] ? "met" : invariants.length > decided.length ? "pending" : "not met"}.`,
  "",
);

lines.push("## Hypothesis 5: does linked text matter?", "");
if (!arms) {
  lines.push(
    "Not measured: pass `--arms mining/<run>/arms.json` from a two-arm mining run.",
    "",
    `For reference, approved invariants citing linked text: ${String(approved.filter((i) => i.fromLinkedText).length)} of ${String(approved.length)} (the model's own citation, not the ablation).`,
  );
} else {
  lines.push(
    "| Arm | Candidates | Decided | Approved |",
    "| --- | ---------- | ------- | -------- |",
  );
  for (const arm of ["with_text", "diff_only"]) {
    const ids = new Set(
      Object.entries(arms)
        .filter(([, a]) => a.arm === arm)
        .map(([id]) => id),
    );
    const inArm = invariants.filter((i) => ids.has(i.id));
    lines.push(
      `| ${arm} | ${String(inArm.length)} | ${String(inArm.filter((i) => i.status !== "candidate").length)} | ${String(inArm.filter((i) => i.status === "approved").length)} |`,
    );
  }
  lines.push(
    "",
    "Cases where only the with_text arm produced an approved invariant are the cases where linked text was needed:",
    "",
  );
  const casesApproved = (arm: string): Set<string> =>
    new Set(
      approved
        .map((i) => arms[i.id])
        .filter((a): a is { case: string; arm: string } => a?.arm === arm)
        .map((a) => a.case),
    );
  const withText = casesApproved("with_text");
  const diffOnly = casesApproved("diff_only");
  const needed = [...withText].filter((c) => !diffOnly.has(c));
  lines.push(
    `- ${String(needed.length)} of ${String(withText.size)} cases with an approved with_text invariant${needed.length ? `: ${needed.join(", ")}` : ""}`,
  );
}
lines.push("");

await mkdir(join(resolve(values.out), ".."), { recursive: true });
await writeFile(resolve(values.out), lines.join("\n"));
process.stdout.write(`Wrote ${values.out}\n`);
