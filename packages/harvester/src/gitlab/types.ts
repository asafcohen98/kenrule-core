/** The subset of GitLab REST v4 fields we read. */
export interface GitLabIssue {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  state: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  labels: string[];
  confidential: boolean;
  web_url: string;
  author: { username: string } | null;
  issue_type?: string;
}

export interface GitLabNote {
  id: number;
  body: string;
  system: boolean;
  internal?: boolean;
  confidential?: boolean;
  created_at: string;
  author: { username: string } | null;
}

export interface GitLabProject {
  id: number;
  path_with_namespace: string;
  visibility: "public" | "internal" | "private";
  /** "enabled" means everyone who can see the project can see its issues. */
  issues_access_level?: "enabled" | "private" | "disabled";
}

export interface GitLabMergeRequest {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  state: string;
  created_at: string;
  merged_at: string | null;
  merge_commit_sha: string | null;
  squash_commit_sha: string | null;
  sha: string;
  labels: string[];
  web_url: string;
  author: { username: string } | null;
}

export interface GitLabCommit {
  id: string;
  short_id: string;
  title: string;
  message: string;
  parent_ids: string[];
  created_at: string;
  committed_date: string;
}

export interface GitLabDiff {
  old_path: string;
  new_path: string;
  new_file: boolean;
  deleted_file: boolean;
  renamed_file: boolean;
}
