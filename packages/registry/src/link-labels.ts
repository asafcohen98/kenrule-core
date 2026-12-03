import { randomBytes } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import type { Link } from "@kenrule/shared";
import { RegistryError, type FileRegistry } from "./store.js";

/** One entry of the link-labeling sample (packages/linker/test/fixtures/labeled-links.json). */
export interface LinkLabel {
  link: Link;
  proposed: "correct" | "wrong";
  proposedReason: string;
  confirmed: "correct" | "wrong" | null;
}

/** The owner confirms or flips Claude's proposed link labels. Each change is audit-logged. */
export class LinkLabelFile {
  readonly #path: string;
  readonly #registry: FileRegistry;
  /** Read-change-write runs one at a time, so no confirmation is lost. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(opts: { path: string; registry: FileRegistry }) {
    this.#path = opts.path;
    this.#registry = opts.registry;
  }

  async list(): Promise<LinkLabel[]> {
    const data = JSON.parse(await readFile(this.#path, "utf8")) as unknown;
    if (!Array.isArray(data)) throw new RegistryError("label file is not a list");
    return data as LinkLabel[];
  }

  confirm(index: number, label: "correct" | "wrong", reviewer: string): Promise<LinkLabel> {
    const run = this.#queue.then(
      () => this.#confirm(index, label, reviewer),
      () => this.#confirm(index, label, reviewer),
    );
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #confirm(index: number, label: "correct" | "wrong", reviewer: string): Promise<LinkLabel> {
    const l: string = label; // from the browser: check at runtime
    if (l !== "correct" && l !== "wrong") throw new RegistryError("label must be correct or wrong");
    const all = await this.list();
    const entry = Number.isInteger(index) ? all[index] : undefined;
    if (!entry) throw new RegistryError("no such link");
    // Audit first: a label must never change without a record of who changed it.
    await this.#registry.audit(
      reviewer,
      "confirm_link",
      `${String(index)} ${entry.link.documentId} ${entry.link.target.path} ${label}`,
    );
    entry.confirmed = label;
    const tmp = `${this.#path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, `${JSON.stringify(all, null, 2)}\n`, { flag: "wx" });
    await rename(tmp, this.#path);
    return entry;
  }
}
