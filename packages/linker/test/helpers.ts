// Test builders. All names and paths are from the public gitlab-org/gitlab repository.
import type { Link, SourceDocument, SourceKind } from "@kenrule/shared";
import type { KnownChange, LinkContext } from "../src/index.js";

export const REPO = "gitlab-org/gitlab";

export const P_REFRESH = "app/services/merge_trains/refresh_service.rb";
export const P_REVIEWERS =
  "app/assets/javascripts/sidebar/components/reviewers/sidebar_reviewers.vue";
export const P_AUTOCOMPLETE = "ee/app/graphql/ee/resolvers/autocomplete_users_resolver.rb";
export const P_API_MRS = "lib/api/merge_requests.rb";
export const P_CI_LINT = "lib/api/ci_lint.rb";
export const P_MILESTONE = "app/models/milestone.rb";
export const P_HYPHEN = "app/assets/javascripts/vue_shared/components/merge-train-widget.js";

export const ALL_PATHS = [
  P_REFRESH,
  P_REVIEWERS,
  P_AUTOCOMPLETE,
  P_API_MRS,
  P_CI_LINT,
  P_MILESTONE,
  P_HYPHEN,
];

export const MERGED_AT = "2025-06-01T00:00:00.000Z";
export const SHA = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0";

export const CHANGE: KnownChange = {
  id: "gitlab:gitlab-org/gitlab!217856",
  ref: "gitlab-org/gitlab!217856",
  mergedAt: MERGED_AT,
  commit: SHA,
  paths: [P_REFRESH, P_REVIEWERS],
};

export function hoursAfter(iso: string, hours: number): string {
  return new Date(new Date(iso).getTime() + hours * 3_600_000).toISOString();
}

type DocInput = Partial<Omit<SourceDocument, "refs">> & {
  id: string;
  refs?: Partial<SourceDocument["refs"]>;
};

export function doc(input: DocInput): SourceDocument {
  const kind: SourceKind = input.kind ?? "confluence";
  return {
    url: `https://gitlab.com/${input.id}`,
    text: "",
    createdAt: "2020-01-01T00:00:00.000Z",
    acl: { visibility: "public", principals: [] },
    ...input,
    kind,
    refs: { commits: [], prs: [], tickets: [], files: [], ...input.refs },
  };
}

export function ctx(over: Partial<LinkContext> = {}): LinkContext {
  return { repo: REPO, paths: ALL_PATHS, changes: [CHANGE], ...over };
}

export function linksFor(links: Link[], documentId: string, path?: string): Link[] {
  return links.filter(
    (l) => l.documentId === documentId && (path === undefined || l.target.path === path),
  );
}
