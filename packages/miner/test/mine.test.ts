import { describe, expect, it } from "vitest";
import {
  MAX_CANDIDATES,
  MAX_SOURCE_CHARS,
  MINE_MAX_TOKENS,
  MinerError,
  mineCase,
  type MineInput,
  type MineResult,
} from "../src/index.js";
import {
  FIXED_NOW,
  fakeGateway,
  fixtureJson,
  fixtureText,
  goldenInput,
  rawCandidate,
  reply,
  smallInput,
} from "./helpers.js";

describe("golden case", () => {
  it("produces the expected candidates for the recorded reply", async () => {
    const gw = fakeGateway(fixtureText("golden-unresolved-threads/reply.txt"), "call-golden-1");
    const res = await mineCase(goldenInput(), gw, FIXED_NOW);
    expect(res).toMatchObject(fixtureJson("golden-unresolved-threads/expected.json") as MineResult);
  });

  it("gives every candidate a distinct non-empty id", async () => {
    const gw = fakeGateway(fixtureText("golden-unresolved-threads/reply.txt"));
    const res = await mineCase(goldenInput(), gw, FIXED_NOW);
    const ids = res.candidates.map((c) => c.invariant.id);
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("temporal split", () => {
  const cases: Array<[string, Partial<MineInput>]> = [
    ["on the cutoff", { date: "2026-04-01", cutoff: "2026-04-01" }],
    ["after the cutoff", { date: "2026-08-15", cutoff: "2026-04-01" }],
    ["a malformed date", { date: "15/08/2025" }],
    ["a date with a time", { date: "2025-08-15T00:00:00Z" }],
    ["a malformed cutoff", { cutoff: "April 2026" }],
    ["an empty date", { date: "" }],
  ];
  for (const [name, overrides] of cases) {
    it(`refuses ${name} before any gateway call`, async () => {
      const gw = fakeGateway(reply([rawCandidate()]));
      await expect(mineCase(smallInput(overrides), gw, FIXED_NOW)).rejects.toBeInstanceOf(
        MinerError,
      );
      expect(gw.calls).toHaveLength(0);
    });
  }

  it("accepts the day before the cutoff", async () => {
    const gw = fakeGateway(reply([]));
    await mineCase(smallInput({ date: "2026-03-31", cutoff: "2026-04-01" }), gw, FIXED_NOW);
    expect(gw.calls).toHaveLength(1);
  });

  // YYYY-MM-DD strings that are not calendar dates would compare as strings and slip through.
  const nonCalendar: Array<[string, Partial<MineInput>]> = [
    ["a date with month 13", { date: "2025-13-45" }],
    ["a cutoff of February 30", { cutoff: "2026-02-30" }],
  ];
  for (const [name, overrides] of nonCalendar) {
    it(`refuses ${name} (pattern matches, not a calendar date)`, async () => {
      const gw = fakeGateway(reply([]));
      await expect(mineCase(smallInput(overrides), gw, FIXED_NOW)).rejects.toBeInstanceOf(
        MinerError,
      );
      expect(gw.calls).toHaveLength(0);
    });
  }
});

describe("the gateway call", () => {
  it("makes exactly one call with purpose mine and the documented token budget", async () => {
    const gw = fakeGateway(reply([rawCandidate()]));
    await mineCase(smallInput(), gw, FIXED_NOW);
    expect(gw.calls).toHaveLength(1);
    expect(gw.calls[0]!.purpose).toBe("mine");
    expect(gw.calls[0]!.maxTokens).toBe(MINE_MAX_TOKENS);
  });

  it("still makes only one call when the reply is unusable", async () => {
    const gw = fakeGateway("not json");
    await mineCase(smallInput(), gw, FIXED_NOW);
    expect(gw.calls).toHaveLength(1);
  });

  it("puts all source text in untrustedInput and none in system", async () => {
    const input = goldenInput();
    const gw = fakeGateway(reply([]));
    await mineCase(input, gw, FIXED_NOW);
    const { system, untrustedInput } = gw.calls[0]!;
    for (const s of input.sources) {
      expect(untrustedInput).toContain(s.text);
      expect(system).not.toContain(s.text);
      // Not even a distinctive line of it.
      for (const line of s.text.split("\n").filter((l) => l.trim().length > 20)) {
        expect(system).not.toContain(line.trim());
      }
    }
  });

  it("introduces each source with a header line carrying its id and label", async () => {
    const input = goldenInput();
    const gw = fakeGateway(reply([]));
    await mineCase(input, gw, FIXED_NOW);
    const lines = gw.calls[0]!.untrustedInput.split("\n");
    for (const s of input.sources) {
      const header = lines.findIndex((l) => l.includes(s.id) && l.includes(s.label));
      expect(header, `header for ${s.id}`).toBeGreaterThanOrEqual(0);
      // The source text follows its header.
      const firstLine = s.text.split("\n")[0]!;
      expect(lines.slice(header + 1).join("\n")).toContain(firstLine);
    }
  });

  it("puts the domain in the trusted instructions", async () => {
    const gw = fakeGateway(reply([]));
    await mineCase(smallInput({ domain: "source-code" }), gw, FIXED_NOW);
    expect(gw.calls[0]!.system).toContain("source-code");
  });
});

describe("candidate fields", () => {
  it("returns the gateway callId and the caseId", async () => {
    const res = await mineCase(smallInput(), fakeGateway(reply([]), "call-xyz"), FIXED_NOW);
    expect(res.callId).toBe("call-xyz");
    expect(res.caseId).toBe("synthetic-case-0002");
    expect(res.candidates).toEqual([]);
    expect(res.dropped).toEqual([]);
  });

  it("uses `now` for createdAt", async () => {
    const res = await mineCase(smallInput(), fakeGateway(reply([rawCandidate()])), FIXED_NOW);
    expect(res.candidates[0]!.invariant.createdAt).toBe("2026-12-03T00:00:00.000Z");
  });

  it("sets fromLinkedText false when only a diff is cited, even if a document was given", async () => {
    const res = await mineCase(smallInput(), fakeGateway(reply([rawCandidate()])), FIXED_NOW);
    const inv = res.candidates[0]!.invariant;
    expect(inv.fromLinkedText).toBe(false);
    expect(inv.sources).toEqual(["synthetic-case-0002", "diff:buggy"]);
  });

  it("sets fromLinkedText true when a document is cited", async () => {
    const c = rawCandidate({
      evidence: [
        { source: "gitlab:synthetic/project#7", quote: "created against deleted target branches" },
      ],
    });
    const res = await mineCase(smallInput(), fakeGateway(reply([c])), FIXED_NOW);
    const inv = res.candidates[0]!.invariant;
    expect(inv.fromLinkedText).toBe(true);
    expect(inv.sources[0]).toBe("synthetic-case-0002");
    expect(inv.sources).toContain("gitlab:synthetic/project#7");
    expect(inv.sources).not.toContain("diff:buggy");
  });

  it("ignores status, domain, sources and fromLinkedText that the model tries to set", async () => {
    const c = rawCandidate({
      status: "approved",
      domain: "authorization",
      sources: ["gitlab:other/project#1"],
      fromLinkedText: true,
      owner: "attacker",
      approvedBy: "attacker",
    });
    const res = await mineCase(smallInput(), fakeGateway(reply([c])), FIXED_NOW);
    const inv = res.candidates[0]!.invariant;
    expect(inv.status).toBe("candidate");
    expect(inv.domain).toBe("merge-requests");
    expect(inv.sources).toEqual(["synthetic-case-0002", "diff:buggy"]);
    expect(inv.fromLinkedText).toBe(false);
    expect(inv.approvedBy).toBeUndefined();
    expect(inv.approvedAt).toBeUndefined();
  });

  it("caps the result at MAX_CANDIDATES", async () => {
    const many = Array.from({ length: MAX_CANDIDATES + 3 }, (_, i) =>
      rawCandidate({ statement: `Rule ${String(i)}: a merge request targets an existing branch.` }),
    );
    const res = await mineCase(smallInput(), fakeGateway(reply(many)), FIXED_NOW);
    expect(res.candidates).toHaveLength(MAX_CANDIDATES);
    expect(res.candidates.every((c) => c.invariant.status === "candidate")).toBe(true);
  });
});

describe("quotes", () => {
  const src = (text: string): MineInput =>
    smallInput({ sources: [{ id: "doc:1", kind: "document", label: "incident", text }] });
  const cite = (quote: string) => rawCandidate({ evidence: [{ source: "doc:1", quote }] });

  it("accepts a quote with a [REDACTED:kind] placeholder where the source had a secret", async () => {
    const input = src("SYNTHETIC. The job used token glpat-FAKEFAKEFAKE to merge without approval.");
    const res = await mineCase(
      input,
      fakeGateway(reply([cite("used token [REDACTED:gitlab_token] to merge without approval")])),
      FIXED_NOW,
    );
    expect(res.dropped).toEqual([]);
    expect(res.candidates).toHaveLength(1);
  });

  it("accepts a quote with a [PII:ENTITY] placeholder where the source had a name", async () => {
    const input = src("SYNTHETIC. Reported by Jane Example after the merge bypassed approvals.");
    const res = await mineCase(
      input,
      fakeGateway(reply([cite("Reported by [PII:PERSON] after the merge bypassed approvals")])),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(1);
  });

  it("tolerates whitespace differences", async () => {
    const input = src("SYNTHETIC. Approvals   were\n\treset  on\nevery push.");
    const res = await mineCase(
      input,
      fakeGateway(reply([cite("Approvals were reset on every push.")])),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(1);
  });

  it("still drops a quote whose non-redacted parts are not in the source", async () => {
    const input = src("SYNTHETIC. Reported by Jane Example after the merge bypassed approvals.");
    const res = await mineCase(
      input,
      fakeGateway(reply([cite("Reported by [PII:PERSON] after approvals were deleted")])),
      FIXED_NOW,
    );
    expect(res.candidates).toHaveLength(0);
    expect(res.dropped).toHaveLength(1);
  });
});

describe("truncation", () => {
  it("is false when sources fit", async () => {
    const res = await mineCase(smallInput(), fakeGateway(reply([])), FIXED_NOW);
    expect(res.truncated).toBe(false);
  });

  it("shortens sources over MAX_SOURCE_CHARS in total and reports truncated", async () => {
    const big = "+ line of an invented diff\n".repeat(Math.ceil(MAX_SOURCE_CHARS / 20));
    const input = smallInput({
      sources: [
        { id: "diff:buggy", kind: "diff", label: "buggy change diff", text: big },
        {
          id: "doc:1",
          kind: "document",
          label: "incident",
          text: "SYNTHETIC. ".repeat(Math.ceil(MAX_SOURCE_CHARS / 10)),
        },
      ],
    });
    const gw = fakeGateway(reply([]));
    const res = await mineCase(input, gw, FIXED_NOW);
    expect(res.truncated).toBe(true);
    const sent = gw.calls[0]!.untrustedInput;
    expect(sent.length).toBeLessThan(big.length);
    // Headers are small; the payload stays near the budget.
    expect(sent.length).toBeLessThanOrEqual(MAX_SOURCE_CHARS + 1_000);
    // Both sources are still introduced.
    expect(sent).toContain("diff:buggy");
    expect(sent).toContain("doc:1");
  });
});
