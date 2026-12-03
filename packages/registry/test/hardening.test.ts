import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Invariant } from "@kenrule/shared";
import {
  FileRegistry,
  LinkLabelFile,
  RegistryError,
  type CandidateContext,
  type LinkLabel,
} from "../src/index.js";
import { FIXED, candidate, context, readLines, tempDir } from "./helpers.js";

let dir: string;
let cleanup: () => Promise<void>;
let reg: FileRegistry;

beforeEach(async () => {
  const t = await tempDir();
  dir = t.dir;
  cleanup = t.cleanup;
  reg = new FileRegistry({ dir, now: () => FIXED });
});

afterEach(async () => {
  await cleanup();
});

describe("serialized writes", () => {
  it("two concurrent reviews of one candidate: exactly one succeeds, the other throws RegistryError", async () => {
    await reg.addCandidate(candidate("mr-001"), context(), "miner");
    const results = await Promise.allSettled([
      reg.review({ id: "mr-001", decision: "approve", reviewer: "owner-alice", seconds: 1 }),
      reg.review({
        id: "mr-001",
        decision: "reject",
        reason: "duplicate",
        reviewer: "owner-bob",
        seconds: 1,
      }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect(bad[0]?.reason).toBeInstanceOf(RegistryError);
    expect(await readLines(join(dir, "reviews.jsonl"))).toHaveLength(1);
    expect(await readLines(join(dir, "audit.jsonl"))).toHaveLength(2);
  });

  it("two concurrent adds of one id: exactly one succeeds", async () => {
    const results = await Promise.allSettled([
      reg.addCandidate(candidate("mr-001", { statement: "first wording" }), context(), "miner"),
      reg.addCandidate(candidate("mr-001", { statement: "second wording" }), context(), "miner"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const bad = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(bad?.reason).toBeInstanceOf(RegistryError);
    expect((await reg.get("mr-001"))?.statement).toBe("first wording");
    expect(await readLines(join(dir, "audit.jsonl"))).toHaveLength(1);
  });

  it("many concurrent reviews of different candidates all persist", async () => {
    const ids = ["mr-001", "mr-002", "mr-003", "mr-004", "mr-005"];
    for (const id of ids) await reg.addCandidate(candidate(id), context(), "miner");
    await Promise.all(
      ids.map((id) => reg.review({ id, decision: "approve", reviewer: "owner-alice", seconds: 1 })),
    );
    expect((await reg.list()).every((i) => i.status === "approved")).toBe(true);
    expect(await readLines(join(dir, "reviews.jsonl"))).toHaveLength(5);
  });
});

describe("originalStatement", () => {
  it("an approval with an edited statement records the miner's wording", async () => {
    await reg.addCandidate(candidate("mr-001"), context(), "miner");
    await reg.review({
      id: "mr-001",
      decision: "approve",
      reviewer: "owner-alice",
      seconds: 3,
      statement: "Edited rule.",
    });
    const [rec] = await reg.reviews();
    expect(rec?.edited).toBe(true);
    expect(rec?.originalStatement).toBe(candidate("mr-001").statement);
  });

  it("an unedited approval records no originalStatement", async () => {
    await reg.addCandidate(candidate("mr-001"), context(), "miner");
    await reg.review({ id: "mr-001", decision: "approve", reviewer: "owner-alice", seconds: 3 });
    expect((await reg.reviews())[0]?.originalStatement).toBeUndefined();
  });
});

describe("addCandidate shape validation", () => {
  const badInv: Array<[string, Record<string, unknown>]> = [
    ["approvedBy key (even undefined)", { approvedBy: undefined }],
    ["approvedAt key (even undefined)", { approvedAt: undefined }],
    ["statement not a string", { statement: 42 }],
    ["statement too long", { statement: "x".repeat(2_001) }],
    ["scope missing", { scope: undefined }],
    ["scope.paths not a list", { scope: { paths: "app/" } }],
    ["sources not a list", { sources: "gitlab-issue-000001" }],
    ["fromLinkedText not boolean", { fromLinkedText: "yes" }],
    ["domain missing", { domain: undefined }],
    ["owner missing", { owner: undefined }],
    ["createdAt missing", { createdAt: undefined }],
  ];

  it.each(badInv)("refuses an invariant with %s", async (_n, over) => {
    const inv = { ...candidate("mr-001"), ...over };
    await expect(reg.addCandidate(inv, context(), "miner")).rejects.toThrow(RegistryError);
    expect(await reg.get("mr-001")).toBeNull();
    expect(await readLines(join(dir, "audit.jsonl"))).toEqual([]);
  });

  const link = context().links[0]!;
  const badCtx: Array<[string, Record<string, unknown>]> = [
    ["unknown checkKind", { checkKind: "e2e" }],
    ["missing checkKind", { checkKind: undefined }],
    ["evidence not a list", { evidence: "quote" }],
    ["evidence quote not a string", { evidence: [{ source: "s", quote: 1 }] }],
    ["links not a list", { links: {} }],
    ["unknown link method", { links: [{ ...link, method: "llm_guess" }] }],
    ["confidence above 1", { links: [{ ...link, confidence: 1.5 }] }],
    ["negative confidence", { links: [{ ...link, confidence: -0.1 }] }],
    ["NaN confidence", { links: [{ ...link, confidence: Number.NaN }] }],
    ["string confidence", { links: [{ ...link, confidence: "0.9" }] }],
    ["rationale missing", { rationale: undefined }],
  ];

  it.each(badCtx)("refuses a context with %s", async (_n, over) => {
    const ctx = { ...context(), ...over };
    await expect(reg.addCandidate(candidate("mr-001"), ctx, "miner")).rejects.toThrow(
      RegistryError,
    );
    expect(await reg.get("mr-001")).toBeNull();
    expect(await reg.context("mr-001")).toBeNull();
  });

  it(
    "refuses a semantic link with confidence 1 (contract: semantic links are never 1)",
    async () => {
      const ctx = context({ links: [{ ...link, method: "semantic", confidence: 1 }] });
      await expect(reg.addCandidate(candidate("mr-001"), ctx, "miner")).rejects.toThrow(
        RegistryError,
      );
    },
  );

  it("drops unknown keys from the invariant and context", async () => {
    const inv = {
      ...candidate("mr-001"),
      approved: true,
      ownerOverride: "attacker",
      scope: { paths: ["app/"], extra: 1 },
    } as unknown as Invariant;
    const ctx = {
      ...context(),
      autoApprove: true,
      evidence: [{ source: "s", quote: "q", html: "<b>x</b>" }],
      links: [{ ...link, target: { ...link.target, symbol: "x", injected: "y" }, extra: 1 }],
    } as unknown as CandidateContext;
    await reg.addCandidate(inv, ctx, "miner");
    const got = (await reg.get("mr-001")) as unknown as Record<string, unknown>;
    expect(Object.keys(got).sort()).toEqual(
      [
        "createdAt",
        "domain",
        "fromLinkedText",
        "id",
        "owner",
        "scope",
        "sources",
        "statement",
        "status",
      ].sort(),
    );
    expect(got["scope"]).toEqual({ paths: ["app/"] });
    const c = (await reg.context("mr-001")) as unknown as Record<string, unknown>;
    expect(Object.keys(c).sort()).toEqual(["checkKind", "evidence", "links", "rationale"]);
    expect(c["evidence"]).toEqual([{ source: "s", quote: "q" }]);
    const l = (c["links"] as Array<Record<string, unknown>>)[0]!;
    expect(Object.keys(l).sort()).toEqual([
      "confidence",
      "documentId",
      "evidence",
      "method",
      "target",
    ]);
    expect(Object.keys(l["target"] as object)).not.toContain("injected");
  });

  it("accepts every CheckKind and LinkMethod from the contract", async () => {
    const kinds = ["unit", "property", "integration", "static_rule"] as const;
    const methods = ["explicit_ref", "time_window", "text_anchor", "semantic"] as const;
    for (const [i, k] of kinds.entries()) {
      await reg.addCandidate(
        candidate(`mr-00${i}`),
        context({ checkKind: k, links: [{ ...link, method: methods[i]!, confidence: 0.5 }] }),
        "miner",
      );
    }
    expect(await reg.list()).toHaveLength(4);
  });
});

describe("file name and internal id", () => {
  it("get(id) throws RegistryError when the file holds another id", async () => {
    await mkdir(join(dir, "invariants"), { recursive: true });
    await writeFile(
      join(dir, "invariants", "mr-009.yaml"),
      JSON.stringify(candidate("mr-001"), null, 2),
    );
    await expect(reg.get("mr-009")).rejects.toThrow(RegistryError);
    await expect(
      reg.review({ id: "mr-009", decision: "approve", reviewer: "owner-alice", seconds: 1 }),
    ).rejects.toThrow(RegistryError);
  });

  it("list() skips invalid file names and files whose id doesn't match", async () => {
    await reg.addCandidate(candidate("mr-001"), context(), "miner");
    const inv = join(dir, "invariants");
    await writeFile(join(inv, "mr-009.yaml"), JSON.stringify(candidate("mr-001"), null, 2));
    await writeFile(join(inv, ".hidden.yaml"), JSON.stringify(candidate(".hidden"), null, 2));
    await writeFile(join(inv, "has space.yaml"), JSON.stringify(candidate("has space"), null, 2));
    await writeFile(join(inv, "notes.txt"), "not an invariant");
    await writeFile(join(inv, "mr-002.yaml.abc123.tmp"), "{");
    const all = await reg.list();
    expect(all.map((i) => i.id)).toEqual(["mr-001"]);
  });
});

describe("LinkLabelFile serialization", () => {
  it("concurrent confirms of different indices all persist", async () => {
    const base: LinkLabel = {
      link: context().links[0]!,
      proposed: "correct",
      proposedReason: "r",
      confirmed: null,
    };
    const labels = Array.from({ length: 6 }, (_, i) => ({
      ...base,
      link: { ...base.link, documentId: `gitlab-issue-00001${i}` },
    }));
    const path = join(dir, "labels.json");
    await writeFile(path, JSON.stringify(labels, null, 2));
    const file = new LinkLabelFile({ path, registry: reg });
    await Promise.all(
      labels.map((_, i) => file.confirm(i, i % 2 ? "wrong" : "correct", "owner-alice")),
    );
    const after = JSON.parse(await readFile(path, "utf8")) as LinkLabel[];
    expect(after.map((l) => l.confirmed)).toEqual([
      "correct",
      "wrong",
      "correct",
      "wrong",
      "correct",
      "wrong",
    ]);
    expect(await readLines(join(dir, "audit.jsonl"))).toHaveLength(6);
  });
});
