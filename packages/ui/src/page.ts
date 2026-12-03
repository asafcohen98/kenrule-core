// The review page: one HTML document with inline script and style, allowed by a per-request
// nonce. Every value from the registry (statements, quotes, evidence, ids) is placed with
// textContent or as an attribute value through the DOM API, never parsed as HTML.

export const REJECT_REASONS = [
  "implementation_detail",
  "not_checkable",
  "bad_scope",
  "not_supported",
  "no_longer_intended",
  "duplicate",
] as const;

export function reviewPage(p: {
  nonce: string;
  token: string;
  reviewer: string;
  links: boolean;
}): string {
  // Only server-made values go into the HTML, and only as JSON inside the script, escaped so no
  // value can close the script element.
  const boot = JSON.stringify({
    token: p.token,
    reviewer: p.reviewer,
    links: p.links,
    rejectReasons: REJECT_REASONS,
  }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kenrule review</title>
<style nonce="${p.nonce}">
  body { font: 15px/1.45 system-ui, sans-serif; margin: 0; color: #1d1d1f; background: #f6f6f7; }
  header { background: #fff; border-bottom: 1px solid #ddd; padding: 12px 20px; display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  header h1 { font-size: 17px; margin: 0; }
  nav button { margin-right: 6px; }
  main { max-width: 960px; margin: 0 auto; padding: 16px; }
  .card { background: #fff; border: 1px solid #ddd; border-radius: 8px; padding: 14px 16px; margin-bottom: 14px; }
  .muted { color: #666; font-size: 13px; }
  .status { font-size: 12px; padding: 2px 8px; border-radius: 10px; background: #eee; }
  .approved { background: #d9f2df; } .rejected { background: #f7dcdc; }
  .correct { background: #d9f2df; } .wrong { background: #f7dcdc; }
  textarea { width: 100%; box-sizing: border-box; font: inherit; min-height: 60px; }
  blockquote { margin: 6px 0; padding: 4px 10px; border-left: 3px solid #bbb; background: #fafafa; white-space: pre-wrap; word-break: break-word; }
  code { font-size: 13px; word-break: break-all; }
  table { border-collapse: collapse; width: 100%; }
  td, th { text-align: left; padding: 6px; border-bottom: 1px solid #eee; vertical-align: top; font-size: 14px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 8px; }
  .err { color: #b00020; }
</style>
</head>
<body>
<header>
  <h1>Kenrule review</h1>
  <nav><button id="tab-cands" type="button">Candidates</button><button id="tab-links" type="button">Link labels</button></nav>
  <span class="muted" id="who"></span>
  <span class="muted" id="summary"></span>
</header>
<main id="main"></main>
<script nonce="${p.nonce}">
"use strict";
const BOOT = ${boot};
const main = document.getElementById("main");
// Drop the secret from the address bar; the page keeps it in memory.
history.replaceState(null, "", "/");

/** Runs fn with the card's buttons disabled, so a double click sends one request. */
async function busy(card, fn) {
  const buttons = card.querySelectorAll("button");
  buttons.forEach((b) => { b.disabled = true; });
  try { await fn(); } finally { buttons.forEach((b) => { b.disabled = false; }); }
}

function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "text") e.textContent = String(v);
    else if (k === "class") e.className = String(v);
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, String(v));
  }
  for (const k of kids) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "x-kenrule-token": BOOT.token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    credentials: "omit",
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "request failed");
  return data;
}

function showError(where, e) {
  where.replaceChildren(el("p", { class: "err", text: String(e && e.message || e) }));
}

document.getElementById("who").textContent = "Reviewing as " + BOOT.reviewer;
document.getElementById("tab-cands").addEventListener("click", showCandidates);
const linksTab = document.getElementById("tab-links");
if (BOOT.links) linksTab.addEventListener("click", showLinks); else linksTab.remove();

async function showCandidates() {
  main.replaceChildren(el("p", { class: "muted", text: "Loading…" }));
  let data;
  try { data = await api("/api/candidates"); } catch (e) { return showError(main, e); }
  const list = data.candidates;
  const open = list.filter((c) => c.invariant.status === "candidate");
  document.getElementById("summary").textContent =
    open.length + " to review, " + (list.length - open.length) + " decided";
  main.replaceChildren(el("p", { class: "muted",
    text: "Approve only if all five criteria in docs/approval-criteria.md hold. Otherwise reject with the first that fails." }));
  if (list.length === 0) main.append(el("p", { text: "No candidates in the registry yet." }));
  for (const c of [...open, ...list.filter((c) => c.invariant.status !== "candidate")]) main.append(candidateCard(c));
}

function candidateCard(c) {
  const inv = c.invariant, ctx = c.context || { evidence: [], rationale: "", checkKind: "", links: [] };
  const shownAt = Date.now();
  const card = el("div", { class: "card" });
  card.append(
    el("div", { class: "row" },
      el("strong", { text: inv.id }),
      el("span", { class: "status " + inv.status, text: inv.status }),
      el("span", { class: "muted", text: "domain " + inv.domain + " · check " + (ctx.checkKind || "?") +
        " · from linked text: " + (inv.fromLinkedText ? "yes" : "no") })),
  );
  const statement = el("textarea", { "aria-label": "Rule" });
  statement.value = inv.statement;
  if (inv.status !== "candidate") statement.setAttribute("readonly", "");
  card.append(el("p", { class: "muted", text: "Rule (edit before approving if the wording or scope is off):" }), statement);
  card.append(el("p", { class: "muted", text: "Scope paths:" }),
    el("div", {}, ...inv.scope.paths.map((p) => el("div", {}, el("code", { text: p })))));
  if (ctx.rationale) card.append(el("p", { class: "muted", text: "Why the miner proposed it:" }), el("blockquote", { text: ctx.rationale }));
  card.append(el("p", { class: "muted", text: "Evidence (quotes from the sources; untrusted text):" }));
  for (const ev of ctx.evidence) card.append(el("div", {}, el("code", { text: ev.source })), el("blockquote", { text: ev.quote }));
  if (ctx.links.length) {
    const t = el("table", {}, el("tr", {}, el("th", { text: "Source" }), el("th", { text: "Code" }),
      el("th", { text: "Method" }), el("th", { text: "Conf." }), el("th", { text: "Why" })));
    for (const l of ctx.links) t.append(el("tr", {}, el("td", {}, el("code", { text: l.documentId })),
      el("td", {}, el("code", { text: l.target.path })), el("td", { text: l.method }),
      el("td", { text: l.confidence }), el("td", { text: l.evidence })));
    card.append(el("p", { class: "muted", text: "Linked sources:" }), t);
  }
  card.append(el("p", { class: "muted", text: "Sources: " + inv.sources.join(", ") }));
  if (inv.status !== "candidate") {
    if (inv.approvedBy) card.append(el("p", { class: "muted", text: "Approved by " + inv.approvedBy + " at " + inv.approvedAt }));
    return card;
  }
  const reason = el("select", { "aria-label": "Reject reason" }, el("option", { value: "", text: "Reject reason…" }),
    ...BOOT.rejectReasons.map((r) => el("option", { value: r, text: r })));
  const note = el("input", { type: "text", placeholder: "Note (e.g. duplicate of …)", size: 30 });
  const msg = el("span", { class: "muted" });
  const decide = async (decision) => {
    const seconds = Math.round((Date.now() - shownAt) / 1000);
    const body = { id: inv.id, decision, seconds };
    if (decision === "approve") body.statement = statement.value;
    else {
      if (!reason.value) { msg.textContent = "Pick a reject reason first."; return; }
      body.reason = reason.value + (note.value.trim() ? ": " + note.value.trim() : "");
    }
    await busy(card, async () => {
      try { await api("/api/review", body); await showCandidates(); } catch (e) { showError(msg, e); }
    });
  };
  card.append(el("div", { class: "row" },
    el("button", { type: "button", text: "Approve", onclick: () => decide("approve") }),
    reason, note,
    el("button", { type: "button", text: "Reject", onclick: () => decide("reject") }), msg));
  return card;
}

async function showLinks() {
  main.replaceChildren(el("p", { class: "muted", text: "Loading…" }));
  let data;
  try { data = await api("/api/links"); } catch (e) { return showError(main, e); }
  const labels = data.labels;
  const done = labels.filter((l) => l.confirmed !== null).length;
  document.getElementById("summary").textContent = done + " of " + labels.length + " links confirmed";
  main.replaceChildren(el("p", { class: "muted",
    text: "Claude proposed a label for each link. Confirm it or flip it. A link is correct if the source document is really about that code." }));
  labels.forEach((l, i) => {
    const card = el("div", { class: "card" });
    const msg = el("span", { class: "muted" });
    const set = async (label) => {
      await busy(card, async () => {
        try { await api("/api/links/confirm", { index: i, label }); await showLinks(); } catch (e) { showError(msg, e); }
      });
    };
    card.append(
      el("div", { class: "row" }, el("strong", { text: "#" + i }), el("span", { text: l.link.method + " · " + l.link.confidence }),
        el("span", { class: "status " + (l.confirmed || ""), text: l.confirmed ? "confirmed " + l.confirmed : "not confirmed" })),
      el("div", {}, el("code", { text: l.link.documentId }), " → ", el("code", { text: l.link.target.path })),
      el("blockquote", { text: l.link.evidence }),
      el("p", {}, el("span", { class: "status " + l.proposed, text: "proposed " + l.proposed }), " ", l.proposedReason),
      el("div", { class: "row" },
        el("button", { type: "button", text: "Correct", onclick: () => set("correct") }),
        el("button", { type: "button", text: "Wrong", onclick: () => set("wrong") }), msg),
    );
    main.append(card);
  });
}

showCandidates();
</script>
</body>
</html>
`;
}
