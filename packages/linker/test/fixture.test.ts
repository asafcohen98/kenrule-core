import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { LinkMethod } from "@kenrule/shared";
import { precisionByMethod, type LabeledLink } from "../src/index.js";

// Recorded from public gitlab.com data. Proposed labels are filled; the owner has not confirmed yet.
const fixture = JSON.parse(
  readFileSync(join(__dirname, "fixtures", "labeled-links.json"), "utf8"),
) as LabeledLink[];

const METHODS: LinkMethod[] = ["explicit_ref", "time_window", "text_anchor", "semantic"];
const TARGET_PRECISION = 0.8;

describe("labeled-links.json shape", () => {
  it("has 50 entries", () => {
    expect(Array.isArray(fixture)).toBe(true);
    expect(fixture).toHaveLength(50);
  });

  it.each(fixture.map((e, i) => [i, e] as const))("entry %i is a valid LabeledLink", (_i, e) => {
    const l = e.link;
    expect(typeof l.documentId).toBe("string");
    expect(l.documentId.length).toBeGreaterThan(0);
    expect(typeof l.target.repo).toBe("string");
    expect(l.target.repo.length).toBeGreaterThan(0);
    expect(typeof l.target.path).toBe("string");
    expect(l.target.path.length).toBeGreaterThan(0);
    expect(METHODS).toContain(l.method);
    expect(l.confidence).toBeGreaterThanOrEqual(0);
    expect(l.confidence).toBeLessThanOrEqual(1);
    if (l.method === "semantic") expect(l.confidence).toBeLessThan(1);
    expect(typeof l.evidence).toBe("string");
    expect(l.evidence.trim().length).toBeGreaterThan(0);
    expect(l.evidence.length).toBeLessThanOrEqual(200);
    expect(["correct", "wrong"]).toContain(e.proposed);
    expect(typeof e.proposedReason).toBe("string");
    expect(e.proposedReason.trim().length).toBeGreaterThan(0);
    expect([null, "correct", "wrong"]).toContain(e.confirmed);
  });

  it("has no duplicate (document, path) pairs", () => {
    const keys = fixture.map((e) => `${e.link.documentId}|${e.link.target.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("precision per method on owner-confirmed labels (target 80%)", () => {
  const stats = precisionByMethod(fixture);
  for (const m of METHODS) {
    const confirmed = stats[m]?.confirmed ?? 0;
    it.skipIf(confirmed === 0)(
      `${m}: precision >= ${TARGET_PRECISION * 100}% (skipped until the owner confirms ${m} labels)`,
      () => {
        expect(stats[m]!.precision).not.toBeNull();
        expect(stats[m]!.precision!).toBeGreaterThanOrEqual(TARGET_PRECISION);
      },
    );
  }
});
