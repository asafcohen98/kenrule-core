// Tests for LocalGitRepo, from its doc comments: input checks, and read-only access to a clone.
// No network: `sync` is never called. A tiny temp repo is built where the constructor expects
// the clone (`<cacheDir>/<owner>__<name>`), with invented content.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitHubCodeHost } from "../hosts/github.ts";
import { LocalGitRepo } from "../hosts/local-git.ts";

describe("LocalGitRepo constructor", () => {
  it.each(["a/b/c", "a b/c", "", "saleor", "/saleor", "saleor/", "a/b;rm -rf"])(
    "rejects %j",
    (repo) => {
      expect(() => new LocalGitRepo({ repo, cacheDir: "/nonexistent" })).toThrow();
    },
  );

  it.each(["../x", "a/..", "./."])("rejects dot-only part %j", (repo) => {
    expect(() => new LocalGitRepo({ repo, cacheDir: "/nonexistent" })).toThrow();
  });

  it("accepts owner/name", () => {
    expect(() => new LocalGitRepo({ repo: "saleor/saleor", cacheDir: "/x" })).not.toThrow();
    expect(
      () => new LocalGitRepo({ repo: "saleor/saleor-dashboard", cacheDir: "/x" }),
    ).not.toThrow();
    expect(() => new LocalGitRepo({ repo: "a_b/c.d", cacheDir: "/x" })).not.toThrow();
  });
});

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

describe("LocalGitRepo on a local repository", () => {
  let cache: string;
  let dir: string;
  let repo: LocalGitRepo;
  const shas: Record<string, string> = {};
  const at = (name: string): string => {
    const v = shas[name];
    if (v === undefined) throw new Error(`no commit ${name}`);
    return v;
  };

  const git = (args: string[], date?: string) =>
    execFileSync("git", args, {
      cwd: dir,
      env: date ? { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : ENV,
      encoding: "utf8",
    }).trim();
  const write = (p: string, text: string) => {
    mkdirSync(join(dir, p, ".."), { recursive: true });
    writeFileSync(join(dir, p), text);
  };
  const commit = (name: string, subject: string, date: string, body = "") => {
    git(["add", "-A"]);
    git(["commit", "-q", "-m", subject, ...(body ? ["-m", body] : [])], date);
    shas[name] = git(["rev-parse", "HEAD"]);
  };

  beforeAll(() => {
    cache = mkdtempSync(join(tmpdir(), "kenrule-localgit-"));
    repo = new LocalGitRepo({ repo: "example/shop", cacheDir: cache });
    expect(repo.dir.startsWith(cache)).toBe(true);
    // Build an "upstream" repo, then clone it locally into repo.dir so the clone looks like one
    // made by sync (origin/HEAD set), without any network.
    dir = join(cache, "upstream");
    mkdirSync(dir, { recursive: true });
    git(["init", "-q", "-b", "main"]);

    write("README.md", "shop\n");
    write("-x", "dash file\n");
    commit("init", "Initial commit", "2025-01-01T10:00:00Z");

    write("saleor/checkout/utils.py", "def total():\n    return 0\n");
    write(".github/CODEOWNERS", "* @example/team\n");
    commit("fix1", "Fix checkout total (#10)", "2025-02-01T10:00:00Z", "Closes #3");

    // A side branch merged with a merge commit: only the merge is first-parent.
    git(["checkout", "-q", "-b", "side"]);
    write("saleor/order/models.py", "class Order: ...\n");
    commit("side", "Side work", "2025-02-10T10:00:00Z");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "Merge side (#11)", "side"], "2025-02-15T10:00:00Z");
    shas.merge = git(["rev-parse", "HEAD"]);

    git(["mv", "saleor/checkout/utils.py", "saleor/checkout/helpers.py"]);
    commit("rename", "Rename checkout utils (#12)", "2025-03-01T10:00:00Z");

    write("saleor/checkout/helpers.py", "def total():\n    return 1\n");
    commit("atEnd", "Fix at window end (#13)", "2025-04-01T00:00:00Z");

    execFileSync("git", ["clone", "-q", "--no-hardlinks", dir, repo.dir], { env: ENV });
    dir = repo.dir;
  });

  afterAll(() => {
    if (cache) rmSync(cache, { recursive: true, force: true });
  });

  describe("commitExists", () => {
    it("is true for a full and a short sha that exist", async () => {
      expect(await repo.commitExists(at("fix1"))).toBe(true);
      expect(await repo.commitExists(at("fix1").slice(0, 12))).toBe(true);
    });

    it("is false for a well-formed sha that doesn't exist", async () => {
      expect(await repo.commitExists("0".repeat(40))).toBe(false);
    });

    it.each(["--upload-pack=x", "HEAD", "main", "HEAD~1", "-h", "", `${"a".repeat(40)} --all`])(
      "is false for non-sha input %j",
      async (s) => {
        expect(await repo.commitExists(s)).toBe(false);
      },
    );
  });

  describe("fileAt", () => {
    it("returns the text of a file at a commit", async () => {
      expect(await repo.fileAt(at("fix1"), "saleor/checkout/utils.py")).toBe(
        "def total():\n    return 0\n",
      );
      expect(await repo.fileAt(at("fix1"), ".github/CODEOWNERS")).toBe("* @example/team\n");
    });

    it("returns null for a file that isn't there", async () => {
      expect(await repo.fileAt(at("init"), "saleor/checkout/utils.py")).toBeNull();
      expect(await repo.fileAt(at("rename"), "saleor/checkout/utils.py")).toBeNull();
    });

    it.each(["-x", "--output=/tmp/x", "../README.md", "saleor/../README.md", "saleor/.."])(
      "returns null for unsafe path %j",
      async (p) => {
        expect(await repo.fileAt(at("fix1"), p)).toBeNull();
      },
    );

    // Not specified beyond "never reaches git as a ref": either null or a rejection is fine.
    it.each(["HEAD", "--upload-pack=x", "main"])("never reads a file for non-sha %j", async (s) => {
      const r = await repo.fileAt(s, "README.md").catch(() => null);
      expect(r).toBeNull();
    });
  });

  describe("changedFiles", () => {
    it("lists old and new names of a rename, sorted", async () => {
      expect(await repo.changedFiles(at("rename"))).toEqual([
        "saleor/checkout/helpers.py",
        "saleor/checkout/utils.py",
      ]);
    });

    // "every value taken from repository data is checked before it reaches git".
    it.each(["--output=/tmp/x", "HEAD", "main", "-h", ""])(
      "never lists files for non-sha %j",
      async (s) => {
        const r = await repo.changedFiles(s).catch(() => []);
        expect(r).toEqual([]);
      },
    );
  });

  describe("commits", () => {
    it("lists first-parent commits from start, oldest first", async () => {
      const cs = await repo.commits(
        new Date("2025-01-15T00:00:00Z"),
        new Date("2025-03-15T00:00:00Z"),
      );
      expect(cs.map((c) => c.sha)).toEqual([at("fix1"), at("merge"), at("rename")]);
      expect(cs.map((c) => c.sha)).not.toContain(at("side"));
      expect(cs.map((c) => c.sha)).not.toContain(at("init"));
    });

    it("excludes a commit dated exactly at end", async () => {
      const cs = await repo.commits(
        new Date("2025-01-15T00:00:00Z"),
        new Date("2025-04-01T00:00:00Z"),
      );
      expect(cs.map((c) => c.sha)).toEqual([at("fix1"), at("merge"), at("rename")]);
    });

    it("includes a commit dated exactly at start", async () => {
      const cs = await repo.commits(
        new Date("2025-02-01T10:00:00Z"),
        new Date("2025-02-02T00:00:00Z"),
      );
      expect(cs.map((c) => c.sha)).toEqual([at("fix1")]);
    });

    it("fills sha, parent, date, subject and body", async () => {
      const [c] = await repo.commits(
        new Date("2025-01-15T00:00:00Z"),
        new Date("2025-02-05T00:00:00Z"),
      );
      if (!c) throw new Error("expected one commit");
      expect(c.sha).toBe(at("fix1"));
      expect(c.parent).toBe(at("init"));
      expect(new Date(c.date).toISOString()).toBe("2025-02-01T10:00:00.000Z");
      expect(c.subject).toBe("Fix checkout total (#10)");
      expect(c.body).toContain("Closes #3");
    });
  });

  describe("through GitHubCodeHost", () => {
    it("changedFiles lists old and new names of a rename, sorted", async () => {
      const h = new GitHubCodeHost({ repo: "example/shop", git: repo });
      await h.load(new Date("2025-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
      expect(await h.changedFiles(12)).toEqual([
        "saleor/checkout/helpers.py",
        "saleor/checkout/utils.py",
      ]);
      expect(await h.codeownersAt(at("fix1"))).toBe("* @example/team\n");
      expect(await h.closedIssues(10)).toEqual([3]);
    });

    it("listMergedChanges excludes a change merged exactly at end", async () => {
      const h = new GitHubCodeHost({ repo: "example/shop", git: repo });
      const start = new Date("2025-01-01T00:00:00Z");
      const end = new Date("2025-04-01T00:00:00Z");
      await h.load(start, end);
      const ns = (await h.listMergedChanges(start, end, {})).map((c) => c.number);
      expect(ns).toContain(12);
      expect(ns).not.toContain(13);
    });
  });
});
