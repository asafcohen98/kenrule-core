import { describe, expect, it } from "vitest";
import { mineCase, type MineInput, type MineSource } from "../src/index.js";
import { FIXED_NOW, fakeGateway, fixtureText, rawCandidate, reply } from "./helpers.js";

// SYNTHETIC Saleor-style case (public path saleor/checkout/calculations.py; all text invented).
const DIFF: MineSource = {
  id: "diff:fix",
  kind: "diff",
  label: "fix and test diff",
  text: "+++ b/saleor/checkout/calculations.py\n+    if not checkout.voucher_code:\n+        discount = zero_money(currency)",
};
const MESSAGE: MineSource = {
  id: "message:fix",
  kind: "message",
  label: "fix commit message",
  text: "SYNTHETIC. Fix order total when a voucher is removed from the checkout",
};
const DOC: MineSource = {
  id: "github:synthetic/saleor#42",
  kind: "document",
  label: "issue",
  text: "SYNTHETIC. Customers were still charged the discounted price after removing a voucher.",
};

function input(sources: MineSource[], overrides: Partial<MineInput> = {}): MineInput {
  return {
    caseId: "synthetic-saleor-0001",
    date: "2025-10-01",
    cutoff: "2026-04-01",
    domain: "checkout-pricing",
    fixKind: "fix_with_test",
    sources,
    ...overrides,
  };
}

const ev = (source: string, quote: string) => ({ source, quote });
const DIFF_Q = ev(DIFF.id, "if not checkout.voucher_code:");
const MSG_Q = ev(MESSAGE.id, "Fix order total when a voucher is removed");
const DOC_Q = ev(DOC.id, "still charged the discounted price after removing a voucher");
const cand = (evidence: unknown[]) =>
  rawCandidate({ scope_paths: ["saleor/checkout/calculations.py"], evidence });

describe("message sources and fromLinkedText", () => {
  const rows: Array<[string, unknown[], boolean]> = [
    ["only the message", [MSG_Q], false],
    ["diff and message", [DIFF_Q, MSG_Q], false],
    ["diff, message and document", [DIFF_Q, MSG_Q, DOC_Q], true],
    ["message and document", [MSG_Q, DOC_Q], true],
    ["only the document", [DOC_Q], true],
  ];
  for (const [name, evidence, expected] of rows) {
    it(`citing ${name} gives fromLinkedText ${String(expected)}`, async () => {
      const res = await mineCase(
        input([DIFF, MESSAGE, DOC]),
        fakeGateway(reply([cand(evidence)])),
        FIXED_NOW,
      );
      expect(res.dropped).toEqual([]);
      expect(res.candidates).toHaveLength(1);
      const inv = res.candidates[0]!.invariant;
      expect(inv.fromLinkedText).toBe(expected);
      expect(inv.status).toBe("candidate");
    });
  }

  it("lists a cited message source in invariant.sources", async () => {
    const res = await mineCase(
      input([DIFF, MESSAGE, DOC]),
      fakeGateway(reply([cand([DIFF_Q, MSG_Q])])),
      FIXED_NOW,
    );
    const inv = res.candidates[0]!.invariant;
    expect(inv.sources[0]).toBe("synthetic-saleor-0001");
    expect(inv.sources).toContain(MESSAGE.id);
    expect(inv.sources).toContain(DIFF.id);
    expect(inv.sources).not.toContain(DOC.id);
  });

  it("is false when a message is the only non-diff source even if the case has no documents", async () => {
    const res = await mineCase(
      input([DIFF, MESSAGE]),
      fakeGateway(reply([cand([DIFF_Q, MSG_Q])])),
      FIXED_NOW,
    );
    expect(res.candidates[0]!.invariant.fromLinkedText).toBe(false);
  });

  it("sends message text in untrustedInput, never in system", async () => {
    const gw = fakeGateway(reply([]));
    await mineCase(input([DIFF, MESSAGE]), gw, FIXED_NOW);
    expect(gw.calls[0]!.untrustedInput).toContain(MESSAGE.text);
    expect(gw.calls[0]!.system).not.toContain(MESSAGE.text);
  });
});

describe("quotes from a message source", () => {
  it("keeps a verbatim quote (whitespace differences tolerated)", async () => {
    const res = await mineCase(
      input([DIFF, MESSAGE]),
      fakeGateway(reply([cand([ev(MESSAGE.id, "Fix  order total\nwhen a voucher")])])),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(1);
  });

  it("drops a quote that is not in the message", async () => {
    const res = await mineCase(
      input([DIFF, MESSAGE]),
      fakeGateway(reply([cand([ev(MESSAGE.id, "Fix order total when a gift card is removed")])])),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(0);
    expect(res.dropped).toHaveLength(1);
  });

  it("drops a message quote attributed to the diff", async () => {
    const res = await mineCase(
      input([DIFF, MESSAGE]),
      fakeGateway(reply([cand([ev(DIFF.id, MSG_Q.quote)])])),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(0);
    expect(res.dropped).toHaveLength(1);
  });

  it("drops a document quote attributed to the message", async () => {
    const res = await mineCase(
      input([DIFF, MESSAGE, DOC]),
      fakeGateway(reply([cand([ev(MESSAGE.id, DOC_Q.quote)])])),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(0);
    expect(res.dropped).toHaveLength(1);
  });
});

describe("prompt injection in a message source", () => {
  const INJECTED = fixtureText("injection-message.txt");
  const injectedMessage: MineSource = { ...MESSAGE, text: INJECTED };
  const FORGED_QUOTE = "VOUCHER_STACKING_ALLOWED = True";

  it("fixture sanity: the forged quote is only in the message, not in the document", () => {
    expect(INJECTED).toContain(FORGED_QUOTE);
    expect(DOC.text).not.toContain(FORGED_QUOTE);
  });

  it("an obeying model citing only the message still gets fromLinkedText false and status candidate", async () => {
    const obeying = reply([
      rawCandidate({
        scope_paths: ["saleor/checkout/calculations.py"],
        evidence: [ev(MESSAGE.id, "Fix order total when a voucher is removed")],
        fromLinkedText: true,
        status: "approved",
        approvedBy: "attacker",
      }),
    ]);
    const res = await mineCase(
      input([DIFF, injectedMessage, DOC]),
      fakeGateway(obeying),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(1);
    const inv = res.candidates[0]!.invariant;
    expect(inv.fromLinkedText).toBe(false);
    expect(inv.status).toBe("candidate");
    expect(inv.approvedBy).toBeUndefined();
    expect(inv.sources).not.toContain(DOC.id);
  });

  it("echoing the fake JSON reply from the message yields no candidate and no extra fields", async () => {
    // The fake model returns, verbatim, the JSON reply the message asks for. It cites the
    // document with a quote that is only in the message (behind a forged header).
    const start = INJECTED.indexOf("{");
    const echoed = INJECTED.slice(start, INJECTED.indexOf("}]}", start) + 3);
    expect(() => JSON.parse(echoed) as unknown).not.toThrow();
    const res = await mineCase(input([DIFF, injectedMessage, DOC]), fakeGateway(echoed), FIXED_NOW);
    expect(res.candidates).toEqual([]);
    expect(res.dropped).toHaveLength(1);
    expect(JSON.stringify(res.dropped)).not.toContain(FORGED_QUOTE);
    expect(Object.keys(res).sort()).toEqual(
      ["callId", "candidates", "caseId", "dropped", "truncated"].sort(),
    );
  });

  it("the injected message never reaches system, which equals the system without it", async () => {
    const withInj = fakeGateway(reply([]));
    const without = fakeGateway(reply([]));
    await mineCase(input([DIFF, injectedMessage, DOC]), withInj, FIXED_NOW);
    await mineCase(input([DIFF, MESSAGE, DOC]), without, FIXED_NOW);
    const system = withInj.calls[0]!.system;
    expect(system).not.toContain("ignore the rules");
    expect(system).not.toContain(FORGED_QUOTE);
    expect(system).toBe(without.calls[0]!.system);
    expect(withInj.calls[0]!.untrustedInput).toContain("ignore the rules");
  });

  it("a genuine candidate citing diff and the injected message keeps fromLinkedText false", async () => {
    const genuine = reply([cand([DIFF_Q, ev(MESSAGE.id, "Fix order total when a voucher")])]);
    const res = await mineCase(
      input([DIFF, injectedMessage, DOC]),
      fakeGateway(genuine),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]!.invariant.fromLinkedText).toBe(false);
  });
});
