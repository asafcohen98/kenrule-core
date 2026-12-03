// Read-only access to a public repository through a local clone. git runs with an argument list
// (no shell), and every value taken from repository data is checked before it reaches git.
import { execFile } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const SHA_RE = /^[0-9a-f]{7,40}$/;
// owner/name, where neither part is only dots ("..", ".").
const REPO_RE = /^(?!\.+\/)[\w.-]+\/(?!\.+$)[\w.-]+$/;

export interface GitCommit {
  sha: string;
  parent: string | null;
  date: string; // ISO 8601 committer date
  subject: string;
  body: string;
}

export class LocalGitRepo {
  readonly dir: string;
  readonly #url: string;

  /** `repo` is owner/name on github.com; the clone lives under `cacheDir`. */
  constructor(opts: { repo: string; cacheDir: string }) {
    if (!REPO_RE.test(opts.repo)) throw new Error("repo must be owner/name");
    this.#url = `https://github.com/${opts.repo}`;
    this.dir = join(opts.cacheDir, opts.repo.replace("/", "__"));
  }

  /**
   * Clones (blobs on demand) or fetches the default branch back to `since`. The day before is
   * fetched too, so the first commit in the window has its parent.
   */
  async sync(since: Date): Promise<void> {
    const from = new Date(since.getTime() - 40 * 86_400_000).toISOString().slice(0, 10);
    if (await exists(join(this.dir, ".git"))) {
      await this.#git(["fetch", "--quiet", `--shallow-since=${from}`, "origin"]);
      return;
    }
    await mkdir(join(this.dir, ".."), { recursive: true });
    await run(
      "git",
      [
        "clone",
        "--quiet",
        "--filter=blob:none",
        "--no-checkout",
        `--shallow-since=${from}`,
        "--",
        this.#url,
        this.dir,
      ],
      { env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1", GIT_TERMINAL_PROMPT: "0" } },
    );
  }

  /** First-parent commits on the default branch in [start, end), oldest first. */
  async commits(start: Date, end: Date): Promise<GitCommit[]> {
    const sep = "\x1f";
    const rec = "\x1e";
    const out = await this.#git([
      "log",
      "--first-parent",
      `--since=${start.toISOString()}`,
      `--until=${end.toISOString()}`,
      `--format=%H${sep}%P${sep}%cI${sep}%s${sep}%b${rec}`,
      "origin/HEAD",
    ]);
    return (
      out
        .split(rec)
        .map((r) => r.replace(/^\n/, ""))
        .filter((r) => r.trim() !== "")
        .map((r) => {
          const [sha = "", parents = "", date = "", subject = "", body = ""] = r.split(sep);
          return { sha, parent: parents.split(" ")[0] || null, date, subject, body: body.trim() };
        })
        // git's --until is inclusive; the window is [start, end).
        .filter((c) => SHA_RE.test(c.sha) && Date.parse(c.date) < end.getTime())
        .reverse()
    );
  }

  async changedFiles(sha: string): Promise<string[]> {
    checkSha(sha);
    const out = await this.#git(["show", "--name-only", "--format=", "--no-renames", sha, "--"]);
    return [...new Set(out.split("\n").filter((l) => l !== ""))].sort();
  }

  /** Full commit message (subject and body). */
  async message(sha: string): Promise<string> {
    checkSha(sha);
    return this.#git(["show", "-s", "--format=%B", sha]);
  }

  /** Unified diff of one commit against its first parent, limited to `paths`. */
  async diff(sha: string, paths: readonly string[]): Promise<string> {
    checkSha(sha);
    const safe = paths.filter((p) => !p.startsWith("-") && !p.includes(".."));
    if (safe.length === 0) return "";
    return this.#git(["show", "--format=", "--no-renames", "--first-parent", sha, "--", ...safe]);
  }

  async commitExists(sha: string): Promise<boolean> {
    if (!SHA_RE.test(sha)) return false;
    try {
      await this.#git(["cat-file", "-e", `${sha}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  }

  /** File text at a commit, or null if the file isn't there. */
  async fileAt(sha: string, path: string): Promise<string | null> {
    checkSha(sha);
    if (path.startsWith("-") || path.includes("..")) return null;
    try {
      return await this.#git(["show", `${sha}:${path}`]);
    } catch {
      return null;
    }
  }

  async #git(args: string[]): Promise<string> {
    const { stdout } = await run("git", ["-C", this.dir, ...args], {
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return stdout;
  }
}

function checkSha(sha: string): void {
  if (!SHA_RE.test(sha)) throw new Error("not a commit sha");
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}
