import { describe, expect, it } from "vitest";
import type { Link, LinkMethod } from "@kenrule/shared";
import { precisionByMethod, sampleForLabeling, type LabeledLink } from "../src/index.js";
import { REPO } from "./helpers.js";

function link(method: LinkMethod, doc: string, path: string): Link {
  return { documentId: doc, target: { repo: REPO, path }, method, confidence: 0.5, evidence: "e" };
}

function labeled(
  method: LinkMethod,
  i: number,
  proposed: "correct" | "wrong",
  confirmed: "correct" | "wrong" | null,
): LabeledLink {
  return {
    link: link(method, `doc-${method}-${i}`, `app/x_${i}.rb`),
    proposed,
    proposedReason: "r",
    confirmed,
  };
}

describe("precisionByMethod", () => {
  it("counts confirmed labels only; proposed labels are ignored", () => {
    const r = precisionByMethod([
      labeled("time_window", 1, "correct", "correct"),
      labeled("time_window", 2, "correct", "correct"),
      labeled("time_window", 3, "correct", "wrong"),
      labeled("time_window", 4, "correct", null),
      labeled("time_window", 5, "wrong", null),
    ]);
    expect(r.time_window).toEqual({ confirmed: 3, correct: 2, precision: 2 / 3 });
  });

  it("uses the confirmed label even when it flips the proposal", () => {
    const r = precisionByMethod([
      labeled("explicit_ref", 1, "wrong", "correct"),
      labeled("explicit_ref", 2, "correct", "wrong"),
    ]);
    expect(r.explicit_ref).toEqual({ confirmed: 2, correct: 1, precision: 0.5 });
  });

  it("precision is null when a method has no confirmed labels", () => {
    const r = precisionByMethod([
      labeled("text_anchor", 1, "correct", null),
      labeled("text_anchor", 2, "correct", null),
      labeled("explicit_ref", 1, "correct", "correct"),
    ]);
    expect(r.text_anchor?.precision ?? null).toBeNull();
    expect(r.text_anchor?.confirmed ?? 0).toBe(0);
    expect(r.explicit_ref).toEqual({ confirmed: 1, correct: 1, precision: 1 });
  });

  it("separates methods", () => {
    const r = precisionByMethod([
      labeled("explicit_ref", 1, "correct", "correct"),
      labeled("time_window", 1, "correct", "wrong"),
    ]);
    expect(r.explicit_ref?.precision).toBe(1);
    expect(r.time_window?.precision).toBe(0);
  });
});

describe("sampleForLabeling", () => {
  const links: Link[] = [
    ...Array.from({ length: 30 }, (_, i) => link("explicit_ref", `e${i % 10}`, `app/e_${i}.rb`)),
    ...Array.from({ length: 30 }, (_, i) => link("time_window", `t${i % 10}`, `app/t_${i}.rb`)),
    ...Array.from({ length: 2 }, (_, i) => link("text_anchor", `a${i}`, `app/a_${i}.rb`)),
  ];
  const key = (l: Link) => `${l.method}|${l.documentId}|${l.target.path}`;
  const inputKeys = new Set(links.map(key));
  const count = (s: Link[], m: LinkMethod) => s.filter((l) => l.method === m).length;

  it("is deterministic for a seed", () => {
    expect(sampleForLabeling(links, 20, 7)).toEqual(sampleForLabeling(links, 20, 7));
  });

  it("returns min(size, links.length) links with no duplicates, all from the input", () => {
    for (const size of [0, 1, 5, 20, 62, 100]) {
      const s = sampleForLabeling(links, size, 3);
      expect(s).toHaveLength(Math.min(size, links.length));
      expect(new Set(s.map(key)).size).toBe(s.length);
      for (const l of s) expect(inputKeys.has(key(l))).toBe(true);
    }
  });

  it("returns [] for no links", () => {
    expect(sampleForLabeling([], 10, 1)).toEqual([]);
  });

  it("spreads across methods; a method with few links gives its share to the others", () => {
    const s = sampleForLabeling(links, 20, 11);
    expect(count(s, "text_anchor")).toBe(2);
    expect(count(s, "explicit_ref")).toBeGreaterThanOrEqual(8);
    expect(count(s, "time_window")).toBeGreaterThanOrEqual(8);
    expect(Math.abs(count(s, "explicit_ref") - count(s, "time_window"))).toBeLessThanOrEqual(1);
  });

  it("spreads evenly when every method has enough links", () => {
    const balanced = links.filter((l) => l.method !== "text_anchor");
    const s = sampleForLabeling(balanced, 10, 5);
    expect(count(s, "explicit_ref")).toBe(5);
    expect(count(s, "time_window")).toBe(5);
  });

  it("does not mutate its input", () => {
    const copy = structuredClone(links);
    sampleForLabeling(links, 20, 9);
    expect(links).toEqual(copy);
  });
});
