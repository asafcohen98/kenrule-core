import type { PiiRedactor, RedactionResult } from "../types.js";

interface PresidioFinding {
  entity_type: string;
  start: number;
  end: number;
  score: number;
}

export interface PresidioOptions {
  /** Base URL of the Presidio analyzer, from config (PRESIDIO_URL). Never from source data. */
  baseUrl: string;
  language?: string;
  minScore?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/**
 * Calls Presidio's analyzer and replaces each finding with `[PII:<ENTITY>]`.
 * Any failure throws: the gateway treats that as "redaction failed" and does not call the model.
 */
export class PresidioRedactor implements PiiRedactor {
  readonly #url: URL;
  readonly #language: string;
  readonly #minScore: number;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(opts: PresidioOptions) {
    this.#url = new URL("analyze", withTrailingSlash(opts.baseUrl));
    if (this.#url.protocol !== "http:" && this.#url.protocol !== "https:") {
      throw new Error("PRESIDIO_URL must be http or https");
    }
    this.#language = opts.language ?? "en";
    this.#minScore = opts.minScore ?? 0.5;
    this.#timeoutMs = opts.timeoutMs ?? 10_000;
    this.#fetch = opts.fetch ?? fetch;
  }

  async redact(text: string): Promise<RedactionResult> {
    if (text.length === 0) return { text, counts: {} };
    const res = await this.#fetch(this.#url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, language: this.#language }),
      // Never resend unredacted text to another host.
      redirect: "error",
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    if (!res.ok) throw new Error(`Presidio returned HTTP ${res.status}`);
    // Presidio (Python) counts offsets in code points, not UTF-16 units.
    const findings = parseFindings(await res.json(), codePointToUnitOffsets(text).length - 1);
    return applyFindings(
      text,
      findings.filter((f) => f.score >= this.#minScore),
    );
  }
}

function parseFindings(body: unknown, length: number): PresidioFinding[] {
  if (!Array.isArray(body)) throw new Error("Presidio response is not an array");
  return body.map((f: unknown) => {
    const o = f as Partial<PresidioFinding> | null;
    if (
      !o ||
      typeof o.entity_type !== "string" ||
      !Number.isInteger(o.start) ||
      !Number.isInteger(o.end) ||
      typeof o.score !== "number"
    ) {
      throw new Error("Presidio response has a malformed finding");
    }
    const { start, end } = o as PresidioFinding;
    if (start < 0 || end > length || start >= end) {
      throw new Error("Presidio finding is out of range");
    }
    return o as PresidioFinding;
  });
}

/**
 * Replaces spans right to left; overlapping spans are merged into the earlier one.
 * `start`/`end` are code point offsets, as Presidio returns them.
 */
export function applyFindings(text: string, findings: PresidioFinding[]): RedactionResult {
  const unitOffsets = codePointToUnitOffsets(text);
  const toUnits = (cp: number): number => unitOffsets[cp] ?? text.length;
  const sorted = [...findings].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: PresidioFinding[] = [];
  for (const f of sorted) {
    const last = merged.at(-1);
    if (last && f.start < last.end) last.end = Math.max(last.end, f.end);
    else merged.push({ ...f });
  }
  const counts: Record<string, number> = {};
  let out = text;
  for (const f of merged.reverse()) {
    const kind = f.entity_type.replace(/[^A-Z_]/gi, "").toUpperCase() || "PII";
    counts[kind] = (counts[kind] ?? 0) + 1;
    out = `${out.slice(0, toUnits(f.start))}[PII:${kind}]${out.slice(toUnits(f.end))}`;
  }
  return { text: out, counts };
}

/** offsets[i] = UTF-16 index of the i-th code point; offsets[length] = text.length. */
function codePointToUnitOffsets(text: string): number[] {
  const offsets: number[] = [];
  let unit = 0;
  for (const ch of text) {
    offsets.push(unit);
    unit += ch.length;
  }
  offsets.push(unit);
  return offsets;
}

export function withTrailingSlash(base: string): string {
  return base.endsWith("/") ? base : `${base}/`;
}
