import type { CheckKind, ModelGateway } from "@kenrule/shared";
import { mineSystemPrompt, mineUntrustedInput } from "./prompts/mine.js";
import type { MineInput, MineResult, MinedCandidate, MineSource } from "./types.js";

/** Untrusted characters sent per call, across all sources. Larger sources are shortened. */
export const MAX_SOURCE_CHARS = 120_000;
export const MAX_CANDIDATES = 5;
export const MINE_MAX_TOKENS = 32_000;

const CHECK_KINDS: ReadonlySet<string> = new Set([
  "unit",
  "property",
  "integration",
  "static_rule",
]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Placeholders the gateway puts where it redacted text.
const REDACTION_RE = /\[(?:REDACTED|PII):[A-Za-z_]+\]/g;

export class MinerError extends Error {
  override readonly name = "MinerError";
}

/**
 * Proposes candidate invariants for one train case. Every candidate is `status: "candidate"`;
 * only the owner review flow approves. Model output is untrusted: it is parsed, validated and
 * each quote must appear in the source it cites, or the candidate is dropped.
 */
export async function mineCase(
  input: MineInput,
  gateway: ModelGateway,
  now: () => Date = () => new Date(),
): Promise<MineResult> {
  assertTrainCase(input);
  if (input.sources.length === 0) throw new MinerError("no sources to mine");
  const ids = new Set<string>();
  for (const s of input.sources) {
    if (!/^[\w:./!#@-]{1,200}$/.test(s.id) || ids.has(s.id))
      throw new MinerError("invalid or duplicate source id");
    ids.add(s.id);
  }

  const max = input.maxCandidates ?? MAX_CANDIDATES;
  if (!Number.isInteger(max) || max < 1 || max > MAX_CANDIDATES)
    throw new MinerError(`maxCandidates must be 1 to ${String(MAX_CANDIDATES)}`);
  const { sources, truncated } = fitBudget(input.sources, MAX_SOURCE_CHARS);
  const res = await gateway.complete({
    purpose: "mine",
    system: mineSystemPrompt({
      domain: input.domain,
      fixKind: input.fixKind,
      maxCandidates: max,
    }),
    untrustedInput: mineUntrustedInput(sources),
    maxTokens: MINE_MAX_TOKENS,
  });

  const raw = parseJsonObject(res.text);
  const list = raw && Array.isArray(raw["candidates"]) ? (raw["candidates"] as unknown[]) : null;
  if (!list)
    return {
      caseId: input.caseId,
      callId: res.callId,
      candidates: [],
      dropped: [{ index: -1, reason: "reply is not the expected JSON object" }],
      truncated,
    };

  const byId = new Map(sources.map((s) => [s.id, s]));
  const candidates: MinedCandidate[] = [];
  const dropped: MineResult["dropped"] = [];
  const createdAt = now().toISOString();
  list.forEach((item, index) => {
    if (index >= max) {
      dropped.push({ index, reason: "over the candidate limit" });
      return;
    }
    const v = validate(item, byId);
    if (typeof v === "string") {
      dropped.push({ index, reason: v });
      return;
    }
    const cited = [...new Set(v.evidence.map((e) => e.source))];
    candidates.push({
      invariant: {
        id: `cand-${input.caseId}-${String(candidates.length + 1)}`,
        domain: input.domain,
        owner: "unassigned",
        statement: v.statement,
        scope: { paths: v.scopePaths },
        sources: [input.caseId, ...cited],
        fromLinkedText: cited.some((id) => byId.get(id)?.kind === "document"),
        status: "candidate",
        createdAt,
      },
      evidence: v.evidence,
      rationale: v.rationale,
      checkKind: v.checkKind,
    });
  });
  return { caseId: input.caseId, callId: res.callId, candidates, dropped, truncated };
}

export function assertTrainCase(input: Pick<MineInput, "date" | "cutoff">): void {
  if (!isCalendarDate(input.date) || !isCalendarDate(input.cutoff))
    throw new MinerError("date and cutoff must be real YYYY-MM-DD dates");
  if (input.date >= input.cutoff)
    throw new MinerError("case is on or after the cutoff: test cases are never mined");
}

function isCalendarDate(d: string): boolean {
  if (!DATE_RE.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

interface Valid {
  statement: string;
  scopePaths: string[];
  checkKind: CheckKind;
  evidence: Array<{ source: string; quote: string }>;
  rationale: string;
}

function validate(item: unknown, byId: Map<string, MineSource>): Valid | string {
  if (!isRecord(item)) return "candidate is not an object";
  const statement = cleanText(item["statement"], 600);
  if (!statement) return "missing statement";
  const rationale = cleanText(item["rationale"], 600) ?? "";
  const kind = item["check_kind"];
  if (typeof kind !== "string" || !CHECK_KINDS.has(kind)) return "invalid check_kind";
  const paths = item["scope_paths"];
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 20)
    return "scope_paths must list 1 to 20 paths";
  const scopePaths: string[] = [];
  for (const p of paths) {
    if (typeof p !== "string" || !isSafeRepoPath(p)) return "invalid scope path";
    scopePaths.push(p);
  }
  const ev = item["evidence"];
  if (!Array.isArray(ev) || ev.length === 0 || ev.length > 10)
    return "evidence must list 1 to 10 quotes";
  const evidence: Valid["evidence"] = [];
  for (const e of ev) {
    if (!isRecord(e) || typeof e["source"] !== "string" || typeof e["quote"] !== "string")
      return "invalid evidence item";
    const src = byId.get(e["source"]);
    if (!src) return "evidence cites an unknown source";
    const quote = e["quote"].trim();
    if (quote.length === 0 || quote.length > 300) return "evidence quote is empty or too long";
    if (!quoteAppearsIn(quote, src.text)) return "evidence quote not found in the cited source";
    evidence.push({ source: src.id, quote });
  }
  return { statement, scopePaths, checkKind: kind as CheckKind, evidence, rationale };
}

/** The quote, minus redaction placeholders, must appear in the source (whitespace-insensitive). */
export function quoteAppearsIn(quote: string, text: string): boolean {
  const hay = squash(text);
  const parts = quote
    .split(REDACTION_RE)
    .map(squash)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return false;
  let from = 0;
  for (const part of parts) {
    const at = hay.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

function squash(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function isSafeRepoPath(p: string): boolean {
  return (
    p.length > 0 &&
    p.length <= 300 &&
    !p.startsWith("/") &&
    !p.split("/").some((seg) => seg === ".." || seg === ".") &&
    /^[\w./*@+-]+$/.test(p)
  );
}

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  return s.length === 0 ? null : s.slice(0, max);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The reply's JSON object: the whole reply, else the span from the first "{" to the last "}". */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  for (const candidate of [text.trim(), text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)]) {
    if (!candidate.startsWith("{")) continue;
    try {
      const v: unknown = JSON.parse(candidate);
      if (isRecord(v)) return v;
    } catch {
      // try the next form
    }
  }
  return null;
}

/** Shortens sources so the total fits; diffs keep their head, every source keeps a fair share. */
export function fitBudget(
  sources: MineSource[],
  budget: number,
): { sources: MineSource[]; truncated: boolean } {
  const total = sources.reduce((n, s) => n + s.text.length, 0);
  if (total <= budget) return { sources, truncated: false };
  const marker = "\n[... truncated to fit the input budget ...]";
  // Water-fill: small sources stay whole, large ones share what is left.
  const sorted = [...sources].sort((a, b) => a.text.length - b.text.length);
  let left = budget;
  const cap = new Map<string, number>();
  sorted.forEach((s, i) => {
    const share = Math.floor(left / (sorted.length - i));
    const keep = Math.min(s.text.length, share);
    cap.set(s.id, keep);
    left -= keep;
  });
  return {
    sources: sources.map((s) => {
      const keep = cap.get(s.id) ?? s.text.length;
      return keep >= s.text.length
        ? s
        : { ...s, text: s.text.slice(0, Math.max(0, keep - marker.length)) + marker };
    }),
    truncated: true,
  };
}
