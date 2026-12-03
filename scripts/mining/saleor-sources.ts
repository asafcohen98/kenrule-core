// Miner sources for a fix-with-test case (Saleor), from a local clone: the fix's code diff, the
// test it added or changed, and its own commit message. Git only, so there is no linked text
// (PR descriptions and issues need the GitHub API); such cases can't measure hypothesis 5.
import type { MineSource } from "../../packages/miner/dist/index.js";
import type { LocalGitRepo } from "../backtest/hosts/local-git.ts";

export interface FixCase {
  id: string;
  date: string;
  split: string;
  fix_kind: string;
  fix_commit: string;
  production_files: string[];
  test_files: string[];
  domains: string[];
  revert_reason: { class: string };
  notes: string;
}

export async function fixSources(git: LocalGitRepo, c: FixCase): Promise<MineSource[]> {
  const out: MineSource[] = [
    {
      id: "diff:fix",
      kind: "diff",
      label: "code change of the fix",
      text: await git.diff(c.fix_commit, c.production_files),
    },
    {
      id: "diff:test",
      kind: "diff",
      label: "test added or changed by the fix",
      text: await git.diff(c.fix_commit, c.test_files),
    },
  ];
  const message = (await git.message(c.fix_commit)).trim();
  if (message)
    out.push({
      id: "message:fix",
      kind: "message",
      label: "the fix's commit message",
      text: message,
    });
  return out.filter((s) => s.text.trim() !== "");
}
