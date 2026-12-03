import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Invariant } from "@kenrule/shared";
import type { CandidateContext } from "../src/index.js";

// Invented data shaped after public GitLab merge-request behavior. No customer data.

export const FIXED = new Date("2026-03-04T05:06:07.000Z");

export function candidate(id: string, over: Partial<Invariant> = {}): Invariant {
  return {
    id,
    domain: "merge_requests",
    owner: "owner-alice",
    statement:
      "A merge request with unresolved threads cannot be merged when the project requires thread resolution.",
    scope: { paths: ["app/models/merge_request.rb", "app/services/merge_requests/"] },
    sources: ["gitlab-issue-000001", "gitlab-mr-000002"],
    fromLinkedText: true,
    status: "candidate",
    createdAt: "2026-03-01T00:00:00.000Z",
    ...over,
  };
}

export function context(over: Partial<CandidateContext> = {}): CandidateContext {
  return {
    evidence: [
      { source: "gitlab-issue-000001", quote: "Merged with an open thread, see the bug." },
    ],
    rationale: "The issue shows the rule was broken once.",
    checkKind: "unit",
    links: [
      {
        documentId: "gitlab-issue-000001",
        target: { repo: "gitlab-org/gitlab", path: "app/models/merge_request.rb" },
        method: "explicit_ref",
        confidence: 0.9,
        evidence: "issue references the file",
      },
    ],
    ...over,
  };
}

export async function tempDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "kenrule-registry-test-"));
  return { dir: root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

export async function readLines(path: string): Promise<string[]> {
  try {
    return (await readFile(path, "utf8")).split("\n").filter((l) => l.trim() !== "");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Every file under `root`, relative, sorted. */
export async function tree(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string, rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(d, e.name), r);
      else out.push(r);
    }
  }
  await walk(root, "");
  return out.sort();
}
