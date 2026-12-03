import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { AuditEntry, AuditSink } from "./types.js";

/** Append-only JSON Lines file, created with owner-only permissions. */
export class FileAuditSink implements AuditSink {
  constructor(private readonly path: string) {}

  async append(entry: AuditEntry): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await appendFile(this.path, `${JSON.stringify(entry)}\n`, { flag: "a", mode: 0o600 });
  }
}
