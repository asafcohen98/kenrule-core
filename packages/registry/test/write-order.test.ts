import { join, basename, dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXED, candidate, context, tempDir } from "./helpers.js";

// Records the order of file writes the registry makes, by wrapping node:fs/promises.
const events: string[] = [];
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const name = (p: unknown) => `${basename(dirname(String(p)))}/${basename(String(p))}`;
  return {
    ...real,
    default: real,
    appendFile: async (...a: Parameters<typeof real.appendFile>) => {
      events.push(`append ${basename(a[0] as string)}`);
      return real.appendFile(...a);
    },
    rename: async (from: string, to: string) => {
      events.push(`place ${name(to)}`);
      return real.rename(from, to);
    },
    link: async (from: string, to: string) => {
      events.push(`place ${name(to)}`);
      return real.link(from, to);
    },
    writeFile: async (...a: Parameters<typeof real.writeFile>) => {
      if (!(a[0] as string).endsWith(".tmp")) events.push(`place ${name(a[0])}`);
      return real.writeFile(...a);
    },
  };
});

const { FileRegistry } = await import("../src/index.js");

let dir: string;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  const t = await tempDir();
  dir = t.dir;
  cleanup = t.cleanup;
  events.length = 0;
});

afterEach(async () => {
  await cleanup();
});

const idx = (e: string) => {
  const i = events.indexOf(e);
  expect(i, `${e} in ${JSON.stringify(events)}`).toBeGreaterThanOrEqual(0);
  return i;
};

describe("records are written before the invariant file", () => {
  it("addCandidate: audit entry before the invariant file", async () => {
    const reg = new FileRegistry({ dir: join(dir, "r"), now: () => FIXED });
    await reg.addCandidate(candidate("mr-001"), context(), "miner");
    expect(idx("append audit.jsonl")).toBeLessThan(idx("place invariants/mr-001.yaml"));
  });

  it("review: audit and review records before the invariant file", async () => {
    const reg = new FileRegistry({ dir: join(dir, "r"), now: () => FIXED });
    await reg.addCandidate(candidate("mr-001"), context(), "miner");
    events.length = 0;
    await reg.review({ id: "mr-001", decision: "approve", reviewer: "owner-alice", seconds: 1 });
    const inv = idx("place invariants/mr-001.yaml");
    expect(idx("append audit.jsonl")).toBeLessThan(inv);
    expect(idx("append reviews.jsonl")).toBeLessThan(inv);
  });
});
