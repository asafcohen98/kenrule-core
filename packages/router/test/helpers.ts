import { Worker } from "node:worker_threads";
import type { Codeowners } from "../src/index.js";

/** The parsed structure without the `matches` closures, so two parses can be compared with toEqual. */
export function shape(co: Codeowners): unknown {
  return co.sections.map((s) => ({
    name: s.name,
    optional: s.optional,
    defaultOwners: [...s.defaultOwners],
    entries: s.entries.map((e) => ({
      pattern: e.pattern,
      owners: [...e.owners],
      exclude: e.exclude,
      line: e.line,
      sectionOwners: [...e.sectionOwners],
    })),
  }));
}

const MODULE_URL = new URL("../src/codeowners.ts", import.meta.url).href;

export type WorkerJob =
  | { kind: "glob"; pattern: string; path: string }
  | { kind: "entry"; text: string; path: string }
  /** Sanity only: a known catastrophic regex, to prove the harness detects a hang. */
  | { kind: "regex"; source: string; path: string };

// Synchronous catastrophic matching blocks the event loop, so a vitest timeout cannot stop it.
// The worker imports the router module itself and runs the matcher there; the main thread
// terminates it after `ms`.
const WORKER_CODE = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const { job, moduleUrl } = workerData;
  if (job.kind === "regex") { parentPort.postMessage(new RegExp(job.source).test(job.path)); return; }
  const m = await import(moduleUrl);
  parentPort.postMessage("ready");
  const result = job.kind === "glob"
    ? m.compileGlob(job.pattern)(job.path)
    : m.parseCodeowners(job.text).sections[0].entries[0].matches(job.path);
  parentPort.postMessage(result);
})().catch((e) => { throw e; });
`;

/** Resolves to the matcher's result, or "timeout" if it ran longer than `ms` (module load not counted). */
export function runInWorker(job: WorkerJob, ms: number): Promise<boolean | "timeout"> {
  const worker = new Worker(WORKER_CODE, {
    eval: true,
    workerData: { job, moduleUrl: MODULE_URL },
  });
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const arm = (): void => {
      timer = setTimeout(() => {
        void worker.terminate().then(() => {
          resolve("timeout");
        });
      }, ms);
    };
    if (job.kind === "regex") arm();
    worker.on("message", (v: boolean | "ready") => {
      if (v === "ready") {
        arm();
        return;
      }
      clearTimeout(timer);
      void worker.terminate().then(() => {
        resolve(v);
      });
    });
    worker.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
