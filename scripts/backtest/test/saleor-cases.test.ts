// Data test over backtest/saleor/cases/*.yaml, from the case format in
// .claude/skills/write-backtest-case/SKILL.md and backtest/saleor/config.yaml.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { classifyFix } from "../fix-reasons.ts";
import { domainOf, isProductionPath, isTestFile } from "../python-paths.ts";
import { REASON_CLASSES } from "../reasons.ts";

const root = new URL("../../../backtest/saleor/", import.meta.url);
const config = parse(readFileSync(new URL("config.yaml", root), "utf8")) as {
  cutoff: string | Date;
  window_start: string | Date;
  window_end: string | Date;
  domain_by_app: Record<string, string[]>;
  domain: string;
  neighbors: string[];
  countable_reasons: string[];
};
const day = (d: unknown) =>
  d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
const cutoff = day(config.cutoff);

const files = readdirSync(new URL("cases/", root)).filter((f) => f.endsWith(".yaml"));
const cases = files.map((f) => ({
  file: f,
  c: parse(readFileSync(new URL(`cases/${f}`, root), "utf8")) as Record<string, unknown>,
}));

// Hand labels: case id -> { class, note }. The harvest applies them over the rule label.
const labels = (parse(readFileSync(new URL("fix-reasons.yaml", root), "utf8")) ?? {}) as Record<
  string,
  { class: string; note: string }
>;
const byId = new Map(cases.map(({ c }) => [String(c.id), c]));
type Reason = { class: string; source: string; basis: string };

const SKILL_FIELDS = [
  "id",
  "date",
  "source",
  "buggy_commit",
  "fix_commit",
  "files",
  "domains",
  "cross_domain",
  "linked_documents",
  "revert_reason",
  "notes",
];
const SHA = /^[0-9a-f]{40}$/;

describe("backtest/saleor/cases", () => {
  it("has cases", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it("ids are unique and match the file name", () => {
    const ids = cases.map(({ c }) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { file, c } of cases) expect(`${String(c.id)}.yaml`).toBe(file);
  });

  describe.each(cases)("$file", ({ c }) => {
    it("has the SKILL.md fields plus split, fix_kind, test_files, production_files", () => {
      for (const f of SKILL_FIELDS) expect(c, f).toHaveProperty(f);
      expect(["train", "test"]).toContain(c.split);
      expect(c.fix_kind).toBe("forward_fix");
      expect(Array.isArray(c.test_files) && (c.test_files as unknown[]).length).toBeGreaterThan(0);
      expect(
        Array.isArray(c.production_files) && (c.production_files as unknown[]).length,
      ).toBeGreaterThan(0);
    });

    it("has well-formed commits, and buggy_commit differs from fix_commit", () => {
      expect(c.buggy_commit).toMatch(SHA);
      expect(c.fix_commit).toMatch(SHA);
      expect(c.buggy_commit).not.toBe(c.fix_commit);
    });

    it("test_files and production_files are among files", () => {
      const all = new Set(c.files as string[]);
      for (const f of [...(c.test_files as string[]), ...(c.production_files as string[])]) {
        expect(all.has(f), f).toBe(true);
      }
    });

    it("split matches the date against the cutoff, inside the window", () => {
      const d = day(c.date);
      expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(d >= day(config.window_start)).toBe(true);
      expect(d < day(config.window_end)).toBe(true);
      if (d > cutoff) expect(c.split).toBe("test");
      if (d < cutoff) expect(c.split).toBe("train");
    });

    it("has a valid revert_reason and a public source", () => {
      const r = c.revert_reason as { class: string; source: string; basis: string };
      expect(REASON_CLASSES).toContain(r.class);
      expect(["manual", "rule"]).toContain(r.source);
      expect(typeof r.basis).toBe("string");
      expect(String(c.source)).toMatch(/^https:\/\/github\.com\/saleor\/saleor\//);
    });

    it("cross_domain is true exactly when there is more than one domain", () => {
      expect(c.cross_domain).toBe((c.domains as string[]).length > 1);
    });
  });
});

describe("backtest/saleor/fix-reasons.yaml (hand labels)", () => {
  const entries = Object.entries(labels);

  it("has labels", () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  describe.each(entries)("%s", (id, label) => {
    it("names an existing case", () => {
      expect(byId.has(id), id).toBe(true);
    });

    it("has a known class and a note", () => {
      expect(REASON_CLASSES).toContain(label.class);
      expect(typeof label.note).toBe("string");
      expect(label.note.length).toBeGreaterThan(0);
    });

    it("is applied to the case: class, source manual, basis = note", () => {
      const r = byId.get(id)?.revert_reason as Reason | undefined;
      expect(r).toBeDefined();
      expect(r?.class).toBe(label.class);
      expect(r?.source).toBe("manual");
      expect(r?.basis).toBe(label.note);
    });

    // The file lists "only cases where the rule label is wrong".
    it("differs from the case's rule label", () => {
      expect(byId.get(id)?.revert_reason_rule).not.toBe(label.class);
    });
  });
});

describe("backtest/saleor/cases revert_reason_rule", () => {
  describe.each(cases)("$file", ({ c }) => {
    it("is a known class, equal to classifyFix on the title (notes)", () => {
      expect(REASON_CLASSES).toContain(c.revert_reason_rule);
      expect(c.revert_reason_rule).toBe(classifyFix(String(c.notes)).class);
    });

    it("without a hand label, revert_reason keeps the rule class", () => {
      if (String(c.id) in labels) return;
      const r = c.revert_reason as Reason;
      expect(r.class).toBe(c.revert_reason_rule);
      // With a labels file present every title was read, so the source is manual; without one, rule.
      expect(r.source).toBe(Object.keys(labels).length > 0 ? "manual" : "rule");
    });
  });
});

describe("backtest/saleor/cases paths and domains", () => {
  describe.each(cases)("$file", ({ c }) => {
    it("test_files are test files and production_files are production paths", () => {
      for (const f of c.test_files as string[]) expect(isTestFile(f), f).toBe(true);
      for (const f of c.production_files as string[]) expect(isProductionPath(f), f).toBe(true);
    });

    // Assumption: domains come from the changed production code, not from tests or other files
    // (config.yaml says "domains come from the app folder" without naming which files).
    it("domains come from the app folders of production_files (config domain_by_app)", () => {
      const fromFiles = new Set(
        (c.production_files as string[])
          .map((f) => domainOf(f, config.domain_by_app))
          .filter((d): d is string => d !== null),
      );
      expect([...(c.domains as string[])].sort()).toEqual([...fromFiles].sort());
    });
  });
});

describe("backtest/saleor/config.yaml", () => {
  it("countable_reasons are known classes", () => {
    for (const r of config.countable_reasons) expect(REASON_CLASSES).toContain(r);
  });

  it("domain and neighbors are domains of domain_by_app", () => {
    const ds = Object.keys(config.domain_by_app);
    expect(ds).toContain(config.domain);
    for (const n of config.neighbors) expect(ds).toContain(n);
  });

  it("cutoff is inside the window", () => {
    expect(cutoff > day(config.window_start)).toBe(true);
    expect(cutoff < day(config.window_end)).toBe(true);
  });
});

describe("backtest/saleor/summary.yaml and skipped.md", () => {
  const summary = parse(readFileSync(new URL("summary.yaml", root), "utf8")) as {
    cases: number;
    by_split: Record<string, number>;
    by_revert_reason: Record<string, number>;
    countable_cases: Record<string, number>;
    exam_cases: string[];
    manual_overrides: number;
  };
  const count = (xs: string[]) => {
    const m: Record<string, number> = {};
    for (const x of xs) m[x] = (m[x] ?? 0) + 1;
    return m;
  };

  it("matches the cases on disk", () => {
    expect(summary.cases).toBe(cases.length);
    expect(summary.by_split).toEqual(count(cases.map(({ c }) => String(c.split))));
    expect(summary.by_revert_reason).toEqual(
      count(cases.map(({ c }) => (c.revert_reason as Reason).class)),
    );
    expect(summary.manual_overrides).toBe(Object.keys(labels).length);
  });

  it("counts only countable_reasons, and the exam is every countable test case", () => {
    const countable = cases.filter(({ c }) =>
      config.countable_reasons.includes((c.revert_reason as Reason).class),
    );
    expect(summary.countable_cases).toEqual(count(countable.map(({ c }) => String(c.split))));
    expect([...summary.exam_cases].sort()).toEqual(
      countable
        .filter(({ c }) => c.split === "test")
        .map(({ c }) => String(c.id))
        .sort(),
    );
  });

  it("no skipped commit is also a case", () => {
    const md = readFileSync(new URL("skipped.md", root), "utf8");
    const skipped = [...md.matchAll(/^\| ([0-9a-f]{7,40}) \|/gm)].map((m) => m[1] as string);
    expect(skipped.length).toBeGreaterThan(0);
    for (const { c } of cases) {
      for (const s of skipped) expect(String(c.fix_commit).startsWith(s), s).toBe(false);
    }
  });
});
