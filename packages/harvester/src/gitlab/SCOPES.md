# GitLab connector: scopes

**Default: no token.** Every project we read in the POC (`gitlab-com/gl-infra/production`, `gitlab-org/gitlab`) is public, and the connector only issues `GET` requests to `https://gitlab.com/api/v4`. Unauthenticated requests see only public, non-confidential data.

**Optional token:** set `GITLAB_TOKEN` (resolved by `op run` from `.env.example`) to get the authenticated rate limit. The token must be a personal, project or group access token with exactly one scope:

| Scope      | Why                                                                                                                  | Docs                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `read_api` | Read-only access to the REST API (issues, notes, merge requests, commits, repository files). Grants no write access. | https://docs.gitlab.com/user/profile/personal_access_tokens/#personal-access-token-scopes |

Never grant `api`, `write_repository`, `read_repository` (not needed: files are read through the API), `sudo` or `admin_mode`. Prefer a token with the Guest or Reporter role and an expiry date.

Endpoints used (all `GET`):

- `/projects/:id`: project visibility, for the ACL. https://docs.gitlab.com/api/projects/#get-a-single-project
- `/projects/:id/issues`, `/projects/:id/issues/:iid/notes`: incidents and their comments. https://docs.gitlab.com/api/issues/ · https://docs.gitlab.com/api/notes/
- `/projects/:id/merge_requests`, `/merge_requests/:iid/diffs`, `/merge_requests/:iid/commits`: reverts and regression fixes (backtest). https://docs.gitlab.com/api/merge_requests/
- `/projects/:id/repository/commits/:sha`, `/repository/files/:path/raw`: commit existence and CODEOWNERS at a commit (backtest). https://docs.gitlab.com/api/commits/ · https://docs.gitlab.com/api/repository_files/

**ACL mapping** (`effectiveVisibility` in `incidents.ts`). Without a token: a public project → `public`, since the anonymous API returned it; anything else → `private`. The anonymous API returns `issues_access_level: null`, so it can't be checked. With a token: `public` only if the project is public **and** `issues_access_level` is `enabled`; otherwise `private`. Confidential issue → `restricted` to the project's Reporter+ members and the author. Internal (confidential) comments are never included in a document's text.
