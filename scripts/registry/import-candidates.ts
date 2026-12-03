// Adds the miner's candidates to the registry as `candidate`, with their evidence and the links
// of their source documents, for the owner to review in the UI.
//
//   node scripts/registry/import-candidates.ts [probe/candidates.yaml] [--registry registry]
//
// Never overwrites: a candidate id already in the registry is skipped and reported.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import YAML from "yaml";
import type { Link } from "../../packages/shared/src/index.ts";
import type { MineResult } from "../../packages/miner/dist/index.js";
import { FileRegistry, RegistryError } from "../../packages/registry/dist/index.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    registry: { type: "string", default: "registry" },
    links: { type: "string", default: "backtest/links/links.yaml" },
  },
});
const input = resolve(positionals[0] ?? "probe/candidates.yaml");
const results = YAML.parse(await readFile(input, "utf8")) as Array<MineResult | null>;
let links: Link[] = [];
try {
  links = (YAML.parse(await readFile(resolve(values.links), "utf8")) as { links: Link[] }).links;
} catch {
  process.stderr.write(
    `No links file at ${values.links}; candidates are imported without links.\n`,
  );
}
const registry = new FileRegistry({ dir: resolve(values.registry) });
let added = 0;
let skipped = 0;
for (const r of results) {
  for (const c of r?.candidates ?? []) {
    const docs = new Set(c.invariant.sources);
    try {
      await registry.addCandidate(
        c.invariant,
        {
          evidence: c.evidence,
          rationale: c.rationale,
          checkKind: c.checkKind,
          links: links.filter((l) => docs.has(l.documentId)),
        },
        "miner",
      );
      added += 1;
    } catch (e) {
      if (!(e instanceof RegistryError)) throw e;
      process.stderr.write(`skipped ${c.invariant.id}: ${e.message}\n`);
      skipped += 1;
    }
  }
}
process.stdout.write(`${JSON.stringify({ added, skipped })}\n`);
