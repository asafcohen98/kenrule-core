# runner

Executes selected checks and returns `CheckResult[]`.

Hard rules (generated code is untrusted):
- Each run is an isolated container: no network, no credentials, no host mounts except a read-only copy of the repo.
- CPU, memory and per-check timeouts are always set.
- Never pass environment variables from the host into the container.

Changes here → `security-reviewer` before finishing.
