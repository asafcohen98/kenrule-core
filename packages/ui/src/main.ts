// Starts the owner review page on 127.0.0.1.
//
//   node packages/ui/dist/main.js --reviewer <your-id> [--registry registry]
//     [--labels packages/linker/test/fixtures/labeled-links.json] [--port 4317]
//
// The reviewer id can also come from KENRULE_REVIEWER. It is recorded on every decision.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { FileRegistry, LinkLabelFile } from "@kenrule/registry";
import { startReviewServer } from "./server.js";

const { values } = parseArgs({
  options: {
    reviewer: { type: "string" },
    registry: { type: "string", default: "registry" },
    labels: { type: "string", default: "packages/linker/test/fixtures/labeled-links.json" },
    port: { type: "string", default: "4317" },
  },
});
const reviewer = values.reviewer ?? process.env["KENRULE_REVIEWER"];
if (!reviewer) {
  process.stderr.write(
    "Set --reviewer <your-id> or KENRULE_REVIEWER: decisions record who made them.\n",
  );
  process.exit(2);
}
const registry = new FileRegistry({ dir: resolve(values.registry) });
const labels = values.labels
  ? new LinkLabelFile({ path: resolve(values.labels), registry })
  : undefined;
const s = await startReviewServer({
  registry,
  ...(labels ? { labels } : {}),
  reviewer,
  port: Number(values.port),
});
process.stdout.write(`Review page (this URL is the key; don't share it): ${s.url}/?t=${s.token}\n`);
