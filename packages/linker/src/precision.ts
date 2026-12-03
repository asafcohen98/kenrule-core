import type { Link, LinkMethod } from "@kenrule/shared";

/** A link with a proposed label (Claude) and the owner's confirmed label, the ground truth. */
export interface LabeledLink {
  link: Link;
  proposed: "correct" | "wrong";
  proposedReason: string;
  /** null until the owner confirms or flips the proposal. */
  confirmed: "correct" | "wrong" | null;
}

/** Precision per method over confirmed labels only. Unconfirmed labels are not ground truth. */
export function precisionByMethod(
  labeled: readonly LabeledLink[],
): Record<string, { confirmed: number; correct: number; precision: number | null }> {
  const out: Record<string, { confirmed: number; correct: number; precision: number | null }> = {};
  for (const l of labeled) {
    const e = (out[l.link.method] ??= { confirmed: 0, correct: 0, precision: null });
    if (l.confirmed === null) continue;
    e.confirmed += 1;
    if (l.confirmed === "correct") e.correct += 1;
  }
  for (const e of Object.values(out)) e.precision = e.confirmed ? e.correct / e.confirmed : null;
  return out;
}

/**
 * A deterministic sample of `size` links, spread evenly across methods (a method with fewer links
 * gives its share to the others), and spread across documents within a method.
 */
export function sampleForLabeling(links: readonly Link[], size: number, seed = 1): Link[] {
  const byMethod = new Map<LinkMethod, Link[]>();
  for (const l of links) byMethod.set(l.method, [...(byMethod.get(l.method) ?? []), l]);
  const groups = [...byMethod.values()].map((g) => interleaveByDocument(shuffle(g, seed)));
  const out: Link[] = [];
  let left = Math.min(size, links.length);
  const pending = groups.filter((g) => g.length > 0).sort((a, b) => a.length - b.length);
  while (pending.length > 0) {
    const share = Math.floor(left / pending.length);
    const g = pending.shift() ?? [];
    const take = g.slice(0, Math.max(share, pending.length === 0 ? left : 0));
    out.push(...take);
    left -= take.length;
  }
  return out;
}

function interleaveByDocument(links: Link[]): Link[] {
  const byDoc = new Map<string, Link[]>();
  for (const l of links) byDoc.set(l.documentId, [...(byDoc.get(l.documentId) ?? []), l]);
  const queues = [...byDoc.values()];
  const out: Link[] = [];
  for (let i = 0; out.length < links.length; i++)
    for (const q of queues) if (q[i]) out.push(q[i] as Link);
  return out;
}

function shuffle<T>(xs: readonly T[], seed: number): T[] {
  const a = [...xs];
  let s = seed >>> 0 || 1;
  for (let i = a.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}
