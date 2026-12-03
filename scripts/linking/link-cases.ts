// Links the documents of the trio's train cases to the domain's code, and draws the 50-link
// sample for precision labeling.
//
//   node scripts/linking/link-cases.ts
//
// Public GitLab data only (no token, even if GITLAB_TOKEN is set). Train cases only: test cases
// stay sealed. Writes backtest/links/{documents,links}.yaml and, if absent, the labeling sample
// packages/linker/test/fixtures/labeled-links.json (labels are added by hand, never overwritten).
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import type { SourceDocument } from "../../packages/shared/src/index.ts";
import {
  extractRefs,
  GitLabClient,
  projectPath,
  stderrLogger,
} from "../../packages/harvester/dist/index.js";
import {
  linkDocuments,
  sampleForLabeling,
  type KnownChange,
} from "../../packages/linker/dist/index.js";
import { cachingFetch } from "../backtest/cache-fetch.ts";
import { isProductionFile } from "../backtest/domains.ts";
import { GitLabCodeHost } from "../backtest/hosts/gitlab.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const SAMPLE_SIZE = 50;

interface Config {
  repo: string;
  domain: string;
  neighbors: string[];
  cutoff: string;
  incident_project: string;
  countable_reasons: string[];
}
interface Case {
  id: string;
  date: string;
  split: string;
  buggy_mr: string;
  fix_mr: string;
  domains: string[];
  linked_documents: string[];
  revert_reason: { class: string };
}
interface Mr {
  iid: number;
  title: string;
  description: string | null;
  created_at: string;
  merged_at: string | null;
  merge_commit_sha: string | null;
  squash_commit_sha: string | null;
  web_url: string;
}
interface Issue {
  iid: number;
  title: string;
  description: string | null;
  created_at: string;
  web_url: string;
  confidential?: boolean;
}

const log = stderrLogger;
const client = new GitLabClient({
  token: undefined, // public data only, whatever the environment holds
  fetch: cachingFetch(join(ROOT, ".backtest-cache/http")),
  logger: log,
});

async function main(): Promise<void> {
  const config = YAML.parse(await readFile(join(ROOT, "backtest/config.yaml"), "utf8")) as Config;
  const host = new GitLabCodeHost({ repo: config.repo, client });
  const scope = new Set([config.domain, ...config.neighbors]);
  const cases: Case[] = [];
  for (const f of (await readdir(join(ROOT, "backtest/cases"))).sort()) {
    if (!f.endsWith(".yaml")) continue;
    const c = YAML.parse(await readFile(join(ROOT, "backtest/cases", f), "utf8")) as Case;
    // Train cases only: the test split is never read before week 4.
    if (c.split === "train" && c.date < config.cutoff && c.domains.some((d) => scope.has(d)))
      cases.push(c);
  }
  const countable = cases.filter((c) => config.countable_reasons.includes(c.revert_reason.class));

  const docs = new Map<string, SourceDocument & { caseIds: string[] }>();
  const changes = new Map<string, KnownChange>();
  const paths = new Set<string>();
  const addDoc = (d: SourceDocument, caseId: string): void => {
    const prev = docs.get(d.id);
    if (prev) prev.caseIds.push(caseId);
    else docs.set(d.id, { ...d, caseIds: [caseId] });
  };

  // Changes from every train case in scope give the time_window and reference context;
  // documents come from the countable cases.
  for (const c of cases) {
    for (const url of [c.buggy_mr, c.fix_mr]) {
      const mr = await getMr(config.repo, url);
      if (!mr?.merged_at) continue;
      const id = `gitlab:${config.repo}!${String(mr.iid)}`;
      const files = (await host.changedFiles(mr.iid)).filter(
        (f) => isProductionFile(f) && !isManifest(f),
      );
      files.forEach((p) => paths.add(p));
      changes.set(id, {
        id,
        ref: `${config.repo}!${String(mr.iid)}`,
        mergedAt: mr.merged_at,
        ...((mr.merge_commit_sha ?? mr.squash_commit_sha)
          ? { commit: mr.merge_commit_sha ?? mr.squash_commit_sha ?? "" }
          : {}),
        paths: files,
      });
      if (countable.includes(c)) addDoc(mrDoc(config.repo, mr), c.id);
    }
    if (!countable.includes(c)) continue;
    for (const docId of c.linked_documents) {
      const m = /^gitlab:([\w.-]+(?:\/[\w.-]+)+)#(\d+)$/.exec(docId);
      if (!m?.[1] || !m[2]) continue;
      const issue = await client.tryGet<Issue>(`${projectPath(m[1])}/issues/${m[2]}`);
      if (!issue || issue.confidential === true) continue; // public only
      addDoc(
        issueDoc(m[1], issue, m[1] === config.incident_project ? "incident" : "issue", config.repo),
        c.id,
      );
    }
  }

  const links = linkDocuments([...docs.values()], {
    repo: config.repo,
    paths: [...paths].sort(),
    changes: [...changes.values()],
  });
  const byMethod: Record<string, number> = {};
  for (const l of links) byMethod[l.method] = (byMethod[l.method] ?? 0) + 1;
  log("linking.result", { cases: countable.length, documents: docs.size, links: links.length });

  const dir = join(ROOT, "backtest/links");
  await mkdir(dir, { recursive: true });
  const at = new Date().toISOString().slice(0, 10);
  await writeFile(
    join(dir, "documents.yaml"),
    `# Generated by scripts/linking/link-cases.ts on ${at}. Public GitLab data; text is untrusted.\n` +
      YAML.stringify(
        [...docs.values()].map((d) => ({
          id: d.id,
          kind: d.kind,
          url: d.url,
          title: d.title,
          createdAt: d.createdAt,
          cases: d.caseIds,
          refs: d.refs,
          acl: d.acl,
          text: d.text,
        })),
        { lineWidth: 0 },
      ),
  );
  await writeFile(
    join(dir, "links.yaml"),
    `# Generated by scripts/linking/link-cases.ts on ${at}.\n` +
      YAML.stringify(
        {
          countable_train_cases: countable.map((c) => c.id),
          documents: docs.size,
          candidate_paths: paths.size,
          links_by_method: byMethod,
          links,
        },
        { lineWidth: 0 },
      ),
  );

  const samplePath = join(ROOT, "packages/linker/test/fixtures/labeled-links.json");
  if (await exists(samplePath)) {
    process.stdout.write(`Kept existing ${samplePath} (labels are never overwritten)\n`);
  } else {
    await mkdir(join(samplePath, ".."), { recursive: true });
    const sample = sampleForLabeling(links, SAMPLE_SIZE).map((link) => ({
      link,
      proposed: null,
      proposedReason: "",
      confirmed: null,
    }));
    await writeFile(samplePath, `${JSON.stringify(sample, null, 2)}\n`);
  }
  process.stdout.write(
    `${JSON.stringify({ documents: docs.size, links: links.length, byMethod })}\n`,
  );
}

function mrDoc(repo: string, mr: Mr): SourceDocument {
  const text = mr.description ?? "";
  return {
    id: `gitlab:${repo}!${String(mr.iid)}`,
    kind: "git",
    url: mr.web_url,
    title: mr.title,
    text,
    createdAt: mr.created_at,
    refs: extractRefs(`${mr.title}\n${text}`, repo),
    // Fetched without a token from a public project: public by construction.
    acl: { visibility: "public", principals: [] },
  };
}

function issueDoc(
  project: string,
  i: Issue,
  kind: "incident" | "issue",
  repo: string,
): SourceDocument {
  const text = i.description ?? "";
  return {
    id: `gitlab:${project}#${String(i.iid)}`,
    kind,
    url: i.web_url,
    title: i.title,
    text,
    createdAt: i.created_at,
    refs: extractRefs(`${i.title}\n${text}`, repo),
    acl: { visibility: "public", principals: [] },
  };
}

async function getMr(repo: string, url: string): Promise<Mr | null> {
  const prefix = `https://gitlab.com/${repo}/-/merge_requests/`;
  const n = Number(url.startsWith(prefix) ? url.slice(prefix.length) : NaN);
  if (!Number.isInteger(n) || n <= 0) return null;
  return client.tryGet<Mr>(`${projectPath(repo)}/merge_requests/${String(n)}`);
}

/** Dependency manifests and lock files change with everything; they are not code a rule lives in. */
function isManifest(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return (
    /^(Gemfile|package\.json|yarn\.lock|go\.(mod|sum))/.test(base) ||
    /\.(lock|checksum)$/.test(base)
  );
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

await main();
