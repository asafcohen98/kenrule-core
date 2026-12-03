import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { REJECT_REASONS, reviewPage } from "../src/index.js";

const NONCE = "bm9uY2Vub25jZW5vbmNl";
const TOKEN = "a".repeat(48);

function scriptBody(html: string): string {
  const m = /<script nonce="[^"]*">([\s\S]*?)<\/script>/i.exec(html);
  if (!m) throw new Error("no script");
  return m[1]!;
}

describe("reviewPage", () => {
  it("has exactly one script element, carrying the nonce", () => {
    const html = reviewPage({ nonce: NONCE, token: TOKEN, reviewer: "owner-alice", links: true });
    expect(html.match(/<script\b/gi)).toHaveLength(1);
    expect(html.match(/<\/script/gi)).toHaveLength(1);
    expect(html).toContain(`<script nonce="${NONCE}">`);
  });

  it.each([
    ["reviewer", { reviewer: "</script><script>alert(1)</script>", token: TOKEN }],
    ["reviewer (mixed case)", { reviewer: "</SCRIPT ><img src=x onerror=alert(1)>", token: TOKEN }],
    ["token", { reviewer: "owner-alice", token: "</script><script>alert(2)//" }],
    ["reviewer html comment", { reviewer: "<!--<script>", token: TOKEN }],
  ])("boot data in %s cannot close the script element", (_n, p) => {
    const html = reviewPage({ nonce: NONCE, links: false, ...p });
    expect(html.match(/<\/script/gi)).toHaveLength(1);
    expect(html.match(/<script\b/gi)).toHaveLength(1);
    expect(html).not.toContain("<!--");
    expect(html).not.toMatch(/<img/i);
  });

  it("the script never parses data as HTML", () => {
    const js = scriptBody(
      reviewPage({ nonce: NONCE, token: TOKEN, reviewer: "owner-alice", links: true }),
    );
    for (const sink of [
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "eval(",
      "new Function",
    ])
      expect(js).not.toContain(sink);
  });

  it("puts no inline event handlers in the markup", () => {
    const html = reviewPage({ nonce: NONCE, token: TOKEN, reviewer: "owner-alice", links: true });
    const markup = html.replace(/<script[\s\S]*?<\/script>/i, "");
    expect(markup).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it("removes ?t= from the address bar with history.replaceState", () => {
    const js = scriptBody(reviewPage({ nonce: NONCE, token: TOKEN, reviewer: "owner-alice", links: true }));
    expect(js).toMatch(/history\.replaceState\([^)]*["']\/["']\)/);
  });

  it("disables the card's buttons while a request is in flight (static check)", () => {
    const js = scriptBody(reviewPage({ nonce: NONCE, token: TOKEN, reviewer: "owner-alice", links: true }));
    expect(js).toMatch(/\.disabled\s*=\s*true/);
    expect(js).toMatch(/\.disabled\s*=\s*false/);
    // The re-enable must sit in a finally, so a failed request doesn't leave the card dead.
    expect(js).toMatch(/finally\s*\{[^}]*disabled\s*=\s*false/);
    // Every API call from a card goes through the disabling wrapper.
    const calls = js.match(/api\("\/api\/(review|links\/confirm)"/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    const wrapped = js.match(/busy\([^,]+,\s*async\s*\(\)\s*=>\s*\{\s*try\s*\{\s*await api\("\/api\/(review|links\/confirm)"/g) ?? [];
    expect(wrapped.length).toBe(calls.length);
  });

  it("includes the per-run token and the reviewer in the boot data", () => {
    const html = reviewPage({ nonce: NONCE, token: TOKEN, reviewer: "owner-alice", links: false });
    expect(html).toContain(TOKEN);
    expect(html).toContain("owner-alice");
  });
});

describe("REJECT_REASONS", () => {
  it("equals the six reasons in docs/approval-criteria.md", async () => {
    const doc = await readFile(
      new URL("../../../docs/approval-criteria.md", import.meta.url),
      "utf8",
    );
    const line = doc.split("\n").find((l) => l.startsWith("Reject reasons recorded:"));
    const fromDoc = [...(line ?? "").matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    expect(fromDoc).toHaveLength(6);
    expect([...REJECT_REASONS]).toEqual(fromDoc);
    expect([...REJECT_REASONS]).toEqual([
      "implementation_detail",
      "not_checkable",
      "bad_scope",
      "not_supported",
      "no_longer_intended",
      "duplicate",
    ]);
  });
});
