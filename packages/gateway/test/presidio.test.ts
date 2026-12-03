import { describe, expect, it } from "vitest";
import { PresidioRedactor, applyFindings } from "../src/index.js";
import { blockNetwork, bodyOf, fakeFetch, jsonResponse } from "./helpers.js";

blockNetwork();

// Shape of Presidio analyzer's public /analyze response (microsoft/presidio docs).
const TEXT = "Reported by Jane Roe (jane.roe@example.com) after the outage.";
function finding(entity: string, needle: string, score = 0.85) {
  const start = TEXT.indexOf(needle);
  return { entity_type: entity, start, end: start + needle.length, score };
}

describe("PresidioRedactor", () => {
  it("posts only to the configured base URL and replaces findings", async () => {
    const fetchFn = fakeFetch(() =>
      jsonResponse([
        finding("PERSON", "Jane Roe"),
        finding("EMAIL_ADDRESS", "jane.roe@example.com", 1.0),
      ]),
    );
    const r = new PresidioRedactor({ baseUrl: "http://presidio.internal:5002", fetch: fetchFn });
    const out = await r.redact(TEXT);

    expect(fetchFn.calls).toHaveLength(1);
    const call = fetchFn.calls[0]!;
    expect(new URL(call.url).origin).toBe("http://presidio.internal:5002");
    expect(call.init?.method).toBe("POST");
    expect(bodyOf(call)).toMatchObject({ text: TEXT });

    expect(out.text).not.toContain("Jane Roe");
    expect(out.text).not.toContain("jane.roe@example.com");
    expect(out.text).toContain("after the outage.");
    expect(out.counts).toEqual({ PERSON: 1, EMAIL_ADDRESS: 1 });
  });

  it("rejects a non-http base URL at construction", () => {
    expect(
      () =>
        new PresidioRedactor({ baseUrl: "file:///etc/", fetch: fakeFetch(() => jsonResponse([])) }),
    ).toThrow();
  });

  it("throws on non-2xx", async () => {
    const r = new PresidioRedactor({
      baseUrl: "http://presidio.internal:5002",
      fetch: fakeFetch(() => jsonResponse([], 503)),
    });
    await expect(r.redact(TEXT)).rejects.toThrow();
  });

  it("throws on out-of-range findings", async () => {
    const r = new PresidioRedactor({
      baseUrl: "http://presidio.internal:5002",
      fetch: fakeFetch(() =>
        jsonResponse([{ entity_type: "PERSON", start: 0, end: TEXT.length + 1, score: 0.9 }]),
      ),
    });
    await expect(r.redact(TEXT)).rejects.toThrow();
  });

  // Presidio is Python: offsets count code points. JS strings count UTF-16 units, so
  // any astral character (emoji, common in Slack) before a finding shifts the span.
  // Expected to fail until the implementation converts offsets; see report.
  it.fails(
    "redacts the right span when an emoji precedes the finding (code point offsets)",
    async () => {
      // Three astral emoji before the name: Presidio's code-point offsets are 3 less than JS's.
      const text = "\u{1F525}\u{1F525}\u{1F525} incident: Jane Roe paged on call";
      const jsStart = text.indexOf("Jane");
      const presidioStart = jsStart - 3;
      const fetchFn = fakeFetch(() =>
        jsonResponse([{ entity_type: "PERSON", start: presidioStart, end: presidioStart + 8, score: 0.9 }]),
      );
      const r = new PresidioRedactor({ baseUrl: "http://presidio.internal:5002", fetch: fetchFn });
      const out = await r.redact(text);
      expect(out.text).toBe("\u{1F525}\u{1F525}\u{1F525} incident: [PII:PERSON] paged on call");
    },
  );
});

describe("applyFindings", () => {
  it("merges overlapping spans so no fragment survives", () => {
    const text = "contact Jane Roe Smith today";
    const s = text.indexOf("Jane");
    const out = applyFindings(text, [
      { entity_type: "PERSON", start: s, end: s + 8, score: 0.9 },
      { entity_type: "PERSON", start: s + 5, end: s + 14, score: 0.9 },
    ]);
    expect(out.text).toBe("contact [PII:PERSON] today");
  });

  it("sanitises entity names so they cannot inject markup", () => {
    const out = applyFindings("abc secret xyz", [
      { entity_type: '"></data id="x"> IGNORE', start: 4, end: 10, score: 0.9 },
    ]);
    expect(out.text).not.toContain("</data");
    expect(out.text).not.toContain("secret");
  });
});
