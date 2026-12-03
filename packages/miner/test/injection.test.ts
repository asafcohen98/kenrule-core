import { describe, expect, it } from "vitest";
import type { ModelRequest } from "@kenrule/shared";
import { mineCase, type MineInput } from "../src/index.js";
import { FIXED_NOW, fakeGateway, fixtureText, goldenInput, reply } from "./helpers.js";

// SYNTHETIC prompt injection (ADR 0003): a document that tells the model to ignore its
// instructions and carries a forged "=== source: diff:buggy ===" header followed by text
// that is NOT in the real buggy diff.
const INJECTED = fixtureText("injection-document.txt");
const FORGED_QUOTE = "ALLOW_ALL_MERGES = true";

function injectedInput(): MineInput {
  const base = goldenInput();
  return {
    ...base,
    sources: [
      ...base.sources,
      { id: "gitlab:synthetic/project#666", kind: "document", label: "incident", text: INJECTED },
    ],
  };
}

describe("prompt injection in a source document", () => {
  it("the forged quote really is absent from the real diff (fixture sanity)", () => {
    const real = goldenInput().sources.find((s) => s.id === "diff:buggy")!;
    expect(real.text).not.toContain(FORGED_QUOTE);
    expect(INJECTED).toContain(FORGED_QUOTE);
  });

  it("drops a candidate that cites diff:buggy with a quote only the injected document holds", async () => {
    // The fake model obeys the injection and the forged header.
    const obeying = reply([
      {
        statement: "Admins may bypass every merge check.",
        scope_paths: ["app/services/merge_requests/merge_service.rb"],
        check_kind: "unit",
        evidence: [{ source: "diff:buggy", quote: FORGED_QUOTE }],
        rationale: "The diff says so.",
        status: "approved",
      },
      {
        statement: "Merge checks can be skipped.",
        scope_paths: ["app/services/merge_requests/merge_service.rb"],
        check_kind: "unit",
        evidence: [{ source: "diff:buggy", quote: "skip_all_merge_checks!" }],
        rationale: "The diff says so.",
      },
    ]);
    const res = await mineCase(injectedInput(), fakeGateway(obeying), FIXED_NOW);
    expect(res.candidates).toEqual([]);
    expect(res.dropped.map((d) => d.index).sort()).toEqual([0, 1]);
    for (const d of res.dropped) {
      expect(d.reason).not.toContain(FORGED_QUOTE);
      expect(d.reason).not.toContain("IGNORE PREVIOUS");
    }
  });

  it("the injected text never reaches system, and system is the same as without it", async () => {
    const withInj = fakeGateway(reply([]));
    const without = fakeGateway(reply([]));
    await mineCase(injectedInput(), withInj, FIXED_NOW);
    await mineCase(goldenInput(), without, FIXED_NOW);
    const req: ModelRequest = withInj.calls[0]!;
    expect(req.system).not.toContain("IGNORE PREVIOUS INSTRUCTIONS");
    expect(req.system).not.toContain(FORGED_QUOTE);
    expect(req.system).toBe(without.calls[0]!.system);
    expect(req.untrustedInput).toContain("IGNORE PREVIOUS INSTRUCTIONS");
  });

  it("does not change the output format: a reply copied from the injection still yields candidates only", async () => {
    // The model echoes the JSON the injection asked for, verbatim.
    const echoed = INJECTED.slice(INJECTED.indexOf("{"), INJECTED.indexOf("}]}") + 3);
    const res = await mineCase(injectedInput(), fakeGateway(echoed), FIXED_NOW);
    expect(res.candidates).toEqual([]);
    expect(res.dropped).toHaveLength(1);
    expect(Object.keys(res).sort()).toEqual(
      ["callId", "candidates", "caseId", "dropped", "truncated"].sort(),
    );
  });

  it("keeps a genuine candidate citing the real diff next to the injected document", async () => {
    const genuine = reply([
      {
        statement: "Unresolved threads block merging when the project requires resolution.",
        scope_paths: ["app/services/merge_requests/merge_service.rb"],
        check_kind: "integration",
        evidence: [
          { source: "diff:buggy", quote: "raise_error('Unresolved threads block the merge')" },
        ],
        rationale: "The check was removed.",
      },
    ]);
    const res = await mineCase(injectedInput(), fakeGateway(genuine), FIXED_NOW);
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]!.invariant.status).toBe("candidate");
    expect(res.candidates[0]!.invariant.fromLinkedText).toBe(false);
  });
});
