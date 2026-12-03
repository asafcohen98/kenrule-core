import type { Connector, SourceAcl, SourceDocument } from "@kenrule/shared";
import { silentLogger, type Logger } from "../log.js";
import { assertGitLabUrl, GitLabClient, GitLabHttpError, projectPath } from "./client.js";
import { extractRefs } from "./refs.js";
import type { GitLabIssue, GitLabNote, GitLabProject } from "./types.js";

export interface GitLabIncidentOptions {
  /** Project holding incident issues. Default: the public GitLab.com production tracker. */
  project?: string;
  /** Comma-separated label filter (GitLab AND semantics). Default "incident". */
  labels?: string;
  /**
   * Append non-system, non-internal comments to the document text. Default: only when a
   * token is configured, since gitlab.com requires authentication for the notes API.
   */
  includeNotes?: boolean;
  /** Add MRs that GitLab itself cross-links to the issue (public endpoint). Default true. */
  includeRelatedMergeRequests?: boolean;
  client?: GitLabClient;
  logger?: Logger;
  perPage?: number;
}

const DEFAULT_PROJECT = "gitlab-com/gl-infra/production";

/** Read-only connector: incident issues (with their discussion) → SourceDocument. */
export class GitLabIncidentConnector implements Connector {
  readonly kind = "incident" as const;
  readonly #project: string;
  readonly #labels: string;
  #includeNotes: boolean;
  #includeRelated: boolean;
  readonly #client: GitLabClient;
  readonly #log: Logger;
  readonly #perPage: number;
  #project_: GitLabProject | undefined;

  constructor(opts: GitLabIncidentOptions = {}) {
    this.#project = opts.project ?? DEFAULT_PROJECT;
    projectPath(this.#project); // validate early
    this.#labels = opts.labels ?? "incident";
    this.#log = opts.logger ?? silentLogger;
    this.#client = opts.client ?? new GitLabClient({ logger: this.#log });
    this.#includeNotes = opts.includeNotes ?? this.#client.authenticated;
    this.#includeRelated = opts.includeRelatedMergeRequests ?? true;
    this.#perPage = opts.perPage ?? 100;
  }

  async list(opts: {
    since: string;
    until?: string;
    cursor?: string;
  }): Promise<{ docs: SourceDocument[]; nextCursor?: string }> {
    if (opts.cursor !== undefined && !/^[1-9]\d{0,6}$/.test(opts.cursor)) throw new Error("Invalid cursor");
    const page = opts.cursor === undefined ? 1 : Number(opts.cursor);
    const visibility = await this.#projectVisibility();

    const res = await this.#client.getPage<GitLabIssue>(`${projectPath(this.#project)}/issues`, {
      created_after: new Date(opts.since).toISOString(),
      created_before: opts.until ? new Date(opts.until).toISOString() : undefined,
      labels: this.#labels || undefined,
      order_by: "created_at",
      sort: "asc",
      scope: "all",
      per_page: this.#perPage,
      page,
    });

    const docs: SourceDocument[] = [];
    for (const issue of res.items) {
      const notes = this.#includeNotes ? await this.#notes(issue.iid) : [];
      const related = this.#includeRelated ? await this.#relatedMergeRequests(issue.iid) : [];
      docs.push(toSourceDocument(issue, notes, this.#project, visibility, related));
    }
    this.#log("gitlab.incidents.page", { project: this.#project, page, docs: docs.length });
    return res.nextPage ? { docs, nextCursor: String(res.nextPage) } : { docs };
  }

  async #projectVisibility(): Promise<ProjectAccess> {
    this.#project_ ??= await this.#client.get<GitLabProject>(projectPath(this.#project));
    return effectiveVisibility(this.#project_, this.#client.authenticated);
  }

  async #relatedMergeRequests(iid: number): Promise<string[]> {
    try {
      const mrs = await this.#client.get<Array<{ references?: { full?: unknown } }>>(
        `${projectPath(this.#project)}/issues/${iid}/related_merge_requests`,
        { per_page: 100 },
      );
      return mrs
        .map((m) => m.references?.full)
        .filter((r): r is string => typeof r === "string" && /^[\w.-]+(?:\/[\w.-]+)+![0-9]+$/.test(r));
    } catch (err) {
      if (err instanceof GitLabHttpError && (err.status === 401 || err.status === 403)) {
        this.#includeRelated = false;
        this.#log("gitlab.related_mrs.unavailable", { project: this.#project, status: err.status });
        return [];
      }
      throw err;
    }
  }

  async #notes(iid: number): Promise<GitLabNote[]> {
    try {
      return await this.#allNotes(iid);
    } catch (err) {
      if (err instanceof GitLabHttpError && (err.status === 401 || err.status === 403)) {
        // Notes need auth on gitlab.com. Continue with descriptions only.
        this.#includeNotes = false;
        this.#log("gitlab.notes.unavailable", { project: this.#project, status: err.status });
        return [];
      }
      throw err;
    }
  }

  async #allNotes(iid: number): Promise<GitLabNote[]> {
    const out: GitLabNote[] = [];
    let page: number | undefined = 1;
    while (page) {
      const res: { items: GitLabNote[]; nextPage?: number } = await this.#client.getPage<GitLabNote>(
        `${projectPath(this.#project)}/issues/${iid}/notes`,
        { sort: "asc", order_by: "created_at", per_page: 100, page },
      );
      out.push(...res.items);
      page = res.nextPage;
    }
    return out;
  }
}

/** Maps an issue and its notes to a SourceDocument. Pure. */
export function toSourceDocument(
  issue: GitLabIssue,
  notes: GitLabNote[],
  project: string,
  projectVisibility: ProjectAccess,
  relatedMergeRequests: string[] = [],
): SourceDocument {
  const url = assertGitLabUrl(issue.web_url).toString();
  // Internal (confidential) notes are excluded: their ACL is narrower than the issue's.
  const visibleNotes = notes.filter((n) => !n.system && !n.internal && !n.confidential);
  const text = [
    issue.description ?? "",
    ...visibleNotes.map((n) => `--- comment ${n.id} by @${n.author?.username ?? "unknown"} at ${n.created_at}\n${n.body}`),
  ].join("\n\n");
  const refs = extractRefs(`${issue.title}\n${text}`, project);
  refs.prs = [...new Set([...refs.prs, ...relatedMergeRequests])].sort();
  const doc: SourceDocument = {
    id: `gitlab:${project}#${issue.iid}`,
    kind: "incident",
    url,
    title: issue.title,
    text,
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    refs,
    acl: aclFor(issue, project, projectVisibility),
  };
  if (issue.author) doc.author = issue.author.username;
  return doc;
}

/** ACL from GitLab's own rules: project visibility, narrowed by issue confidentiality. */
export function aclFor(
  issue: Pick<GitLabIssue, "confidential" | "author">,
  project: string,
  visibility: ProjectAccess,
): SourceAcl {
  if (visibility === "public" && !issue.confidential) return { visibility: "public", principals: [] };
  if (issue.confidential) {
    const principals = [`gitlab:project:${project}:reporter+`];
    if (issue.author) principals.push(`gitlab:user:${issue.author.username}`);
    return { visibility: "restricted", principals };
  }
  return {
    visibility: "restricted",
    principals: [visibility === "internal" ? "gitlab:instance:authenticated" : `gitlab:project:${project}:member`],
  };
}

/** Who can see issues: project visibility, narrowed when the issues feature is members-only. */
export type ProjectAccess = GitLabProject["visibility"];

export function effectiveVisibility(p: GitLabProject, authenticated: boolean): ProjectAccess {
  if (!(["public", "internal", "private"] as const).some((v) => v === (p.visibility as string))) return "private";
  // Without a token we only ever see what anonymous users see: if the project is public and
  // we can read its issues anonymously, they are public. (gitlab.com omits
  // issues_access_level from anonymous responses.)
  if (!authenticated) return p.visibility === "public" ? "public" : "private";
  // With a token, members-only issue trackers must not be marked public. Unknown → narrowest.
  if (p.issues_access_level !== "enabled") return "private";
  return p.visibility;
}
