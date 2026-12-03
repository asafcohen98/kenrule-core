import { describe, expect, it } from "vitest";
import { MinerError, mineCase, type MineResult } from "../src/index.js";
import { FIXED_NOW, fakeGateway, rawCandidate, reply, smallInput } from "./helpers.js";

// Distinctive strings that must never appear in `dropped` reasons or error messages.
const SOURCE_CANARY = "CANARY-SOURCE-7f3a";
const MODEL_CANARY = "CANARY-MODEL-91bc";

function expectNoLeak(res: MineResult): void {
  const text = JSON.stringify(res.dropped);
  expect(text).not.toContain(SOURCE_CANARY);
  expect(text).not.toContain(MODEL_CANARY);
}

const canaryInput = () =>
  smallInput({
    sources: [
      {
        id: "diff:buggy",
        kind: "diff",
        label: "buggy change diff",
        text: `+++ b/app/models/merge_request.rb\n-  validate :target_branch_exists ${SOURCE_CANARY}`,
      },
    ],
  });

describe("unusable replies give zero candidates and one dropped entry", () => {
  const replies: Array<[string, string]> = [
    ["prose", `I cannot help with that. ${MODEL_CANARY}`],
    ["truncated JSON", `{"candidates": [{"statement": "${MODEL_CANARY}"`],
    ["a top-level array", JSON.stringify([rawCandidate({ statement: MODEL_CANARY })])],
    ["no candidates key", JSON.stringify({ items: [rawCandidate()], note: MODEL_CANARY })],
    ["candidates not an array", JSON.stringify({ candidates: MODEL_CANARY })],
    ["candidates null", JSON.stringify({ candidates: null })],
    ["empty reply", ""],
  ];
  for (const [name, text] of replies) {
    it(name, async () => {
      const res = await mineCase(canaryInput(), fakeGateway(text), FIXED_NOW);
      expect(res.candidates).toEqual([]);
      expect(res.dropped.length).toBeGreaterThanOrEqual(1);
      for (const d of res.dropped) expect(d.reason.length).toBeGreaterThan(0);
      expectNoLeak(res);
    });
  }
});

describe("invalid candidates are dropped with a reason", () => {
  const bad: Array<[string, Record<string, unknown>]> = [
    [
      "unknown source id",
      { evidence: [{ source: `diff:${MODEL_CANARY}`, quote: "validate :target_branch_exists" }] },
    ],
    [
      "quote not in the cited source",
      { evidence: [{ source: "diff:buggy", quote: `branch check ${MODEL_CANARY}` }] },
    ],
    ["absolute scope path", { scope_paths: [`/etc/${MODEL_CANARY}`] }],
    ["parent traversal at start", { scope_paths: [`../${MODEL_CANARY}/config.yml`] }],
    ["parent traversal in the middle", { scope_paths: [`app/../../${MODEL_CANARY}`] }],
    ["invalid check_kind", { check_kind: `e2e-${MODEL_CANARY}` }],
    ["missing check_kind", { check_kind: undefined }],
    ["missing statement", { statement: undefined, rationale: MODEL_CANARY }],
    ["empty statement", { statement: "   ", rationale: MODEL_CANARY }],
    ["non-string statement", { statement: { text: MODEL_CANARY } }],
    ["empty evidence", { evidence: [], rationale: MODEL_CANARY }],
    ["missing evidence", { evidence: undefined, rationale: MODEL_CANARY }],
  ];
  for (const [name, overrides] of bad) {
    it(name, async () => {
      const good = rawCandidate();
      const res = await mineCase(
        canaryInput(),
        fakeGateway(reply([good, rawCandidate(overrides), good])),
        FIXED_NOW,
      );
      // Only the bad one goes; the others survive.
      expect(res.candidates).toHaveLength(2);
      expect(res.dropped).toHaveLength(1);
      expect(res.dropped[0]!.index).toBe(1);
      expect(res.dropped[0]!.reason.length).toBeGreaterThan(0);
      expectNoLeak(res);
    });
  }

  it("drops a candidate whose quote is in a different source than the one cited", async () => {
    const c = rawCandidate({
      evidence: [{ source: "diff:buggy", quote: "created against deleted target branches" }],
    });
    const res = await mineCase(smallInput(), fakeGateway(reply([c])), FIXED_NOW);
    expect(res.candidates).toHaveLength(0);
    expect(res.dropped).toHaveLength(1);
  });

  it("drops a candidate if any one of its quotes fails", async () => {
    const c = rawCandidate({
      evidence: [
        { source: "diff:buggy", quote: "validate :target_branch_exists" },
        { source: "diff:buggy", quote: "this text is invented" },
      ],
    });
    const res = await mineCase(smallInput(), fakeGateway(reply([c])), FIXED_NOW);
    expect(res.candidates).toHaveLength(0);
  });

  it("drops a non-object candidate", async () => {
    const res = await mineCase(
      canaryInput(),
      fakeGateway(reply([MODEL_CANARY, rawCandidate()])),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(1);
    expect(res.dropped).toEqual([expect.objectContaining({ index: 0 })]);
    expectNoLeak(res);
  });
});

describe("errors do not leak source text", () => {
  it("the temporal-split error names no source text", async () => {
    const input = { ...canaryInput(), date: "2026-05-01" };
    const err = await mineCase(input, fakeGateway(reply([])), FIXED_NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MinerError);
    expect((err as Error).message).not.toContain(SOURCE_CANARY);
  });
});
