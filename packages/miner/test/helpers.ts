import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ModelGateway, ModelRequest } from "@kenrule/shared";
import type { MineInput, MineSource } from "../src/index.js";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));

/** Reads a SYNTHETIC fixture (see fixtures/README.md). */
export function fixtureText(name: string): string {
  return readFileSync(`${FIXTURES}${name}`, "utf8");
}

export function fixtureJson(name: string): unknown {
  return JSON.parse(fixtureText(name));
}

export const goldenInput = (): MineInput =>
  fixtureJson("golden-unresolved-threads/input.json") as MineInput;

export const FIXED_NOW = (): Date => new Date("2026-12-03T00:00:00.000Z");

/** A fake gateway that records every request and returns a canned reply. */
export function fakeGateway(
  reply: string | ((req: ModelRequest) => string),
  callId = "call-fake-1",
): ModelGateway & { calls: ModelRequest[] } {
  const calls: ModelRequest[] = [];
  return {
    calls,
    complete(req: ModelRequest) {
      calls.push(req);
      const text = typeof reply === "function" ? reply(req) : reply;
      return Promise.resolve({ text, callId });
    },
  };
}

/** A small invented case with one diff and one document. */
export function smallInput(overrides: Partial<MineInput> = {}): MineInput {
  const sources: MineSource[] = [
    {
      id: "diff:buggy",
      kind: "diff",
      label: "buggy change diff",
      text: "+++ b/app/models/merge_request.rb\n-  validate :target_branch_exists\n+  # validation moved",
    },
    {
      id: "gitlab:synthetic/project#7",
      kind: "document",
      label: "incident",
      text: "SYNTHETIC. Merge requests were created against deleted target branches.",
    },
  ];
  return {
    caseId: "synthetic-case-0002",
    date: "2025-06-01",
    cutoff: "2026-04-01",
    domain: "merge-requests",
    fixKind: "forward_fix",
    sources,
    ...overrides,
  };
}

/** A candidate as the prompt asks the model to write it, valid against `smallInput()`. */
export function rawCandidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    statement: "A merge request can only target a branch that exists.",
    scope_paths: ["app/models/merge_request.rb"],
    check_kind: "unit",
    evidence: [{ source: "diff:buggy", quote: "validate :target_branch_exists" }],
    rationale: "The validation was removed.",
    ...overrides,
  };
}

export const reply = (candidates: unknown[]): string => JSON.stringify({ candidates });
