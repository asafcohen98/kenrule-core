import { describe, expect, it } from "vitest";
import {
  MAX_CANDIDATES,
  MINE_PROMPT_VERSION,
  MinerError,
  mineCase,
  type MineInput,
} from "../src/index.js";
import { FIXED_NOW, fakeGateway, goldenInput, rawCandidate, reply, smallInput } from "./helpers.js";

async function systemFor(overrides: Partial<MineInput>, base = smallInput()): Promise<string> {
  const gw = fakeGateway(reply([]));
  await mineCase({ ...base, ...overrides }, gw, FIXED_NOW);
  expect(gw.calls).toHaveLength(1);
  return gw.calls[0]!.system;
}

/** Lines of `a` that are not lines of `b`: the part of the prompt specific to `a`. */
const onlyIn = (a: string, b: string): string => {
  const other = new Set(b.split("\n"));
  return a
    .split("\n")
    .filter((l) => !other.has(l))
    .join("\n");
};

describe("prompt version", () => {
  it('is "mine-v2"', () => {
    expect(MINE_PROMPT_VERSION).toBe("mine-v2");
  });
});

describe("fix kinds", () => {
  it("gives three distinct system prompts", async () => {
    const revert = await systemFor({ fixKind: "revert" });
    const forward = await systemFor({ fixKind: "forward_fix" });
    const withTest = await systemFor({ fixKind: "fix_with_test" });
    expect(new Set([revert, forward, withTest]).size).toBe(3);
  });

  it("fix_with_test describes a fix plus the test it added, not a revert", async () => {
    const withTest = await systemFor({ fixKind: "fix_with_test" });
    const revert = await systemFor({ fixKind: "revert" });
    const forward = await systemFor({ fixKind: "forward_fix" });
    const specific = onlyIn(withTest, revert) + "\n" + onlyIn(withTest, forward);
    expect(specific).toMatch(/\btests?\b/i);
    expect(specific).toMatch(/\bfix/i);
    expect(specific).not.toMatch(/revert/i);
  });

  it("revert keeps describing a revert", async () => {
    const revert = await systemFor({ fixKind: "revert" });
    const withTest = await systemFor({ fixKind: "fix_with_test" });
    expect(onlyIn(revert, withTest)).toMatch(/revert/i);
  });

  it("forward_fix keeps describing a breaking change followed by a fix", async () => {
    const forward = await systemFor({ fixKind: "forward_fix" });
    const withTest = await systemFor({ fixKind: "fix_with_test" });
    expect(onlyIn(forward, withTest)).toMatch(/fix/i);
  });

  for (const fixKind of ["revert", "forward_fix", "fix_with_test"]) {
    it(`${fixKind}: no source text in system`, async () => {
      const input = { ...goldenInput(), fixKind };
      const gw = fakeGateway(reply([]));
      await mineCase(input, gw, FIXED_NOW);
      const { system, untrustedInput } = gw.calls[0]!;
      for (const s of input.sources) {
        expect(untrustedInput).toContain(s.text);
        for (const line of s.text.split("\n").filter((l) => l.trim().length > 20)) {
          expect(system).not.toContain(line.trim());
        }
      }
    });
  }
});

describe("maxCandidates validation", () => {
  const bad: Array<[string, number]> = [
    ["0", 0],
    ["-1", -1],
    ["MAX_CANDIDATES + 1", MAX_CANDIDATES + 1],
    ["100", 100],
    ["2.5", 2.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ];
  for (const [name, value] of bad) {
    it(`refuses ${name} before any gateway call`, async () => {
      const gw = fakeGateway(reply([rawCandidate()]));
      await expect(
        mineCase(smallInput({ maxCandidates: value }), gw, FIXED_NOW),
      ).rejects.toBeInstanceOf(MinerError);
      expect(gw.calls).toHaveLength(0);
    });
  }

  it("refuses a numeric string before any gateway call", async () => {
    const gw = fakeGateway(reply([rawCandidate()]));
    const input = { ...smallInput(), maxCandidates: "3" } as unknown as MineInput;
    await expect(mineCase(input, gw, FIXED_NOW)).rejects.toBeInstanceOf(MinerError);
    expect(gw.calls).toHaveLength(0);
  });

  for (const value of [1, 3, MAX_CANDIDATES]) {
    it(`accepts ${String(value)}`, async () => {
      const gw = fakeGateway(reply([]));
      await mineCase(smallInput({ maxCandidates: value }), gw, FIXED_NOW);
      expect(gw.calls).toHaveLength(1);
    });
  }

  it("MAX_CANDIDATES is 5", () => {
    expect(MAX_CANDIDATES).toBe(5);
  });
});

describe("maxCandidates in the prompt", () => {
  for (const n of [1, 2, MAX_CANDIDATES]) {
    it(`states "between 0 and ${String(n)}"`, async () => {
      const system = await systemFor({ maxCandidates: n });
      expect(system).toContain(`between 0 and ${String(n)}`);
    });
  }

  it(`defaults to "between 0 and ${String(MAX_CANDIDATES)}"`, async () => {
    const system = await systemFor({});
    expect(system).toContain(`between 0 and ${String(MAX_CANDIDATES)}`);
  });

  it("a cap of 2 does not state another cap", async () => {
    const system = await systemFor({ maxCandidates: 2 });
    expect(system).not.toContain(`between 0 and ${String(MAX_CANDIDATES)}`);
  });
});

describe("maxCandidates caps results and reports extras in dropped", () => {
  const many = (k: number) =>
    Array.from({ length: k }, (_, i) =>
      rawCandidate({ statement: `Rule ${String(i)}: a merge request targets an existing branch.` }),
    );

  function expectPartition(
    res: Awaited<ReturnType<typeof mineCase>>,
    total: number,
    kept: number,
  ): void {
    expect(res.candidates).toHaveLength(kept);
    expect(res.dropped).toHaveLength(total - kept);
    const keptIdx = res.candidates.map((c) =>
      Number(/^Rule (\d+):/.exec(c.invariant.statement)![1]),
    );
    const droppedIdx = res.dropped.map((d) => d.index);
    expect([...keptIdx, ...droppedIdx].sort((a, b) => a - b)).toEqual(
      Array.from({ length: total }, (_, i) => i),
    );
    for (const d of res.dropped) {
      expect(d.reason.length).toBeGreaterThan(0);
      expect(d.reason).not.toMatch(/Rule \d+:/);
    }
  }

  it("cap 2 with 4 valid candidates keeps 2 and drops 2", async () => {
    const res = await mineCase(
      smallInput({ maxCandidates: 2 }),
      fakeGateway(reply(many(4))),
      FIXED_NOW,
    );
    expectPartition(res, 4, 2);
  });

  it("cap 1 with 3 valid candidates keeps 1 and drops 2", async () => {
    const res = await mineCase(
      smallInput({ maxCandidates: 1 }),
      fakeGateway(reply(many(3))),
      FIXED_NOW,
    );
    expectPartition(res, 3, 1);
  });

  it("default cap: MAX_CANDIDATES + 3 valid candidates keeps MAX_CANDIDATES and drops 3", async () => {
    const res = await mineCase(
      smallInput(),
      fakeGateway(reply(many(MAX_CANDIDATES + 3))),
      FIXED_NOW,
    );
    expectPartition(res, MAX_CANDIDATES + 3, MAX_CANDIDATES);
  });

  it("no extras: exactly N candidates are all kept and nothing is dropped", async () => {
    const res = await mineCase(
      smallInput({ maxCandidates: 3 }),
      fakeGateway(reply(many(3))),
      FIXED_NOW,
    );
    expectPartition(res, 3, 3);
  });

  it("with an invalid candidate among extras, still at most N kept and every index accounted for", async () => {
    // The contract does not say whether the cap applies before or after validation, so this
    // only checks what it does say: at most N kept, the invalid one never kept, the rest dropped.
    const list = many(3);
    list[0] = rawCandidate({ statement: "Rule 0: x", check_kind: "e2e" });
    const res = await mineCase(
      smallInput({ maxCandidates: 2 }),
      fakeGateway(reply(list)),
      FIXED_NOW,
    );
    expect(res.candidates.length).toBeGreaterThanOrEqual(1);
    expectPartition(res, 3, res.candidates.length);
    expect(res.candidates.length).toBeLessThanOrEqual(2);
    expect(res.dropped.map((d) => d.index)).toContain(0);
  });
});
