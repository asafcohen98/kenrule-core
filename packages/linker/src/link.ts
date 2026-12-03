import type { Link, LinkMethod, SourceDocument } from "@kenrule/shared";

/** A merged change whose files are known: the bridge from a reference ("!123") to paths. */
export interface KnownChange {
  /** Document id of the change, e.g. "gitlab:gitlab-org/gitlab!123". */
  id: string;
  /** Reference as it appears in `SourceDocument.refs.prs`, e.g. "gitlab-org/gitlab!123". */
  ref: string;
  mergedAt: string;
  /** Commit that landed the change (full sha). */
  commit?: string;
  paths: string[];
}

export interface LinkContext {
  repo: string;
  /** Code the links may point at: the domain's paths. Links to other paths are not produced. */
  paths: string[];
  changes: KnownChange[];
  /** Max hours from a change merging to a document being created, for `time_window`. */
  timeWindowHours?: number;
}

export const DEFAULT_TIME_WINDOW_HOURS = 72;
const METHOD_ORDER: readonly LinkMethod[] = [
  "explicit_ref",
  "time_window",
  "text_anchor",
  "semantic",
];
const TIME_WINDOW_KINDS: ReadonlySet<string> = new Set(["incident", "issue", "jira", "slack"]);
const MAX_TEXT_SCAN = 200_000;

/**
 * Links documents to code paths. Methods run in order (explicit_ref, time_window, text_anchor);
 * for each document and path only the first method that links is kept. Deterministic, no model
 * calls. Document text is untrusted: it is only matched, never interpreted.
 */
export function linkDocuments(docs: readonly SourceDocument[], ctx: LinkContext): Link[] {
  const paths = new Set(ctx.paths);
  const anchors = anchorIndex(ctx.paths);
  const window = (ctx.timeWindowHours ?? DEFAULT_TIME_WINDOW_HOURS) * 3_600_000;
  const out: Link[] = [];
  for (const doc of docs) {
    const best = new Map<string, Link>();
    const offer = (link: Link): void => {
      const prev = best.get(link.target.path);
      if (
        !prev ||
        METHOD_ORDER.indexOf(link.method) < METHOD_ORDER.indexOf(prev.method) ||
        (link.method === prev.method && link.confidence > prev.confidence)
      )
        best.set(link.target.path, link);
    };
    const make = (
      path: string,
      method: LinkMethod,
      confidence: number,
      evidence: string,
    ): Link => ({
      documentId: doc.id,
      target: { repo: ctx.repo, path },
      method,
      confidence: round(confidence),
      evidence: evidence.slice(0, 200),
    });

    // explicit_ref: the document names the file, or a change or commit whose files are known.
    for (const f of doc.refs.files)
      if (paths.has(f)) offer(make(f, "explicit_ref", 1, `names ${f}`));
    for (const ch of ctx.changes) {
      const self = ch.id === doc.id;
      const viaPr = doc.refs.prs.includes(ch.ref);
      const viaCommit =
        ch.commit !== undefined &&
        doc.refs.commits.some((c) => c.length >= 7 && ch.commit?.startsWith(c));
      if (!self && !viaPr && !viaCommit) continue;
      for (const p of ch.paths) {
        if (!paths.has(p)) continue;
        offer(
          self
            ? make(p, "explicit_ref", 0.95, `is the change ${ch.ref}, which changed ${p}`)
            : make(
                p,
                "explicit_ref",
                0.9,
                `references ${viaPr ? ch.ref : "its commit"}, which changed ${p}`,
              ),
        );
      }
    }

    // time_window: an incident or issue opened shortly after a change merged. Only a fallback:
    // a document that already names its change is not linked to everything else nearby.
    const hasExplicit = [...best.values()].some((l) => l.method === "explicit_ref");
    if (TIME_WINDOW_KINDS.has(doc.kind) && !hasExplicit) {
      const created = Date.parse(doc.createdAt);
      for (const ch of ctx.changes) {
        const dt = created - Date.parse(ch.mergedAt);
        if (!(dt > 0 && dt <= window)) continue;
        const hours = Math.round(dt / 3_600_000);
        // 0.7 right after the merge, falling to 0.3 at the edge of the window.
        const conf = 0.7 - 0.4 * (dt / window);
        for (const p of ch.paths)
          if (paths.has(p))
            offer(
              make(
                p,
                "time_window",
                conf,
                `opened ${String(hours)}h after ${ch.ref} merged, which changed ${p}`,
              ),
            );
      }
    }

    // text_anchor: a file name, class or method name in the text that matches a path.
    const text = `${doc.title ?? ""}\n${doc.text}`.slice(0, MAX_TEXT_SCAN);
    for (const token of tokens(text)) {
      for (const hit of anchors.get(token) ?? []) {
        offer(make(hit.path, "text_anchor", hit.confidence, `mentions \`${token}\` (${hit.path})`));
      }
    }

    out.push(...best.values());
  }
  return out;
}

interface AnchorHit {
  path: string;
  confidence: number;
}

/** Anchors per path: "merge_train_service.rb" (0.7), "MergeTrainService" (0.6), "merge_train_service" (0.5). */
export function anchorIndex(paths: readonly string[]): Map<string, AnchorHit[]> {
  const idx = new Map<string, AnchorHit[]>();
  const add = (k: string, hit: AnchorHit): void => {
    const list = idx.get(k) ?? [];
    if (!list.some((h) => h.path === hit.path)) list.push(hit);
    idx.set(k, list);
  };
  for (const path of paths) {
    const base = path.slice(path.lastIndexOf("/") + 1);
    const dot = base.indexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    // Short or generic names ("index", "base", "show") match too much to be evidence.
    if (stem.length < 8 || !/[_-]/.test(stem)) continue;
    add(base, { path, confidence: 0.7 });
    add(stem, { path, confidence: 0.5 });
    const camel = stem
      .split(/[_-]/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("");
    add(camel, { path, confidence: 0.6 });
  }
  return idx;
}

/**
 * Identifier-like tokens: file names, CamelCase, snake_case, and the last part of A::B.
 * URLs and URL paths ("/dashboard/merge_requests") are removed first: route segments name
 * pages, not files.
 */
export function tokens(raw: string): Set<string> {
  const text = raw
    .replace(/\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s)\]>"']{0,2000}/gi, " ")
    .replace(/(^|[\s(`"'])\/[\w./%-]{1,500}/g, "$1 ");
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z0-9_][A-Za-z0-9_.:-]{0,120}/g)) {
    for (const part of m[0].split("::")) {
      const t = part.replace(/^[.:-]+|[.:-]+$/g, "");
      if (t.length >= 6) out.add(t);
      const base = t.slice(t.lastIndexOf("/") + 1);
      if (base !== t && base.length >= 6) out.add(base);
    }
  }
  for (const m of text.matchAll(/[\w.-]{0,200}\/([\w.-]{6,120})/g)) if (m[1]) out.add(m[1]);
  return out;
}

function round(x: number): number {
  return Math.round(Math.min(1, Math.max(0, x)) * 100) / 100;
}
