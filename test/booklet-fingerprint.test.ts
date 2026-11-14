import { describe, expect, test } from "bun:test";
import type { ParsedBooklet } from "../src/domain/types.ts";
import {
  BOOKLET_PARSER_VERSION,
  compareParserVersions,
  resultsFingerprint,
} from "../src/ingest/booklet.ts";
import { parseIssBooklet } from "../src/parsers/iss-booklet.ts";

async function parsed(): Promise<ParsedBooklet> {
  return parseIssBooklet(
    await Bun.file(`${import.meta.dir}/fixtures/iss-booklet-bilingual.txt`).text(),
  );
}

describe("resultsFingerprint", () => {
  test("is 64 lowercase hex characters and repeatable", async () => {
    const booklet = await parsed();
    const first = await resultsFingerprint(booklet);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await resultsFingerprint(structuredClone(booklet))).toBe(first);
  });

  test("ignores source lines and diagnostics", async () => {
    const booklet = await parsed();
    const moved = structuredClone(booklet);
    for (const event of moved.events) {
      event.line += 40;
      for (const entry of event.entries) {
        entry.line += 40;
        for (const dive of entry.dives) dive.line += 40;
      }
    }
    moved.problems = [{ line: 1, reason: "another diagnostic" }];
    expect(await resultsFingerprint(moved)).toBe(await resultsFingerprint(booklet));
  });

  test("changes with a printed score, diver order, event order, date or result total", async () => {
    const booklet = await parsed();
    const base = await resultsFingerprint(booklet);
    const variants: Array<(copy: ParsedBooklet) => void> = [
      (copy) => {
        copy.events[0].entries[0].dives[0].scores[0] = 7.5;
      },
      (copy) => {
        const synchro = copy.events.find((event) => event.title.startsWith("Open Mixed"));
        synchro?.entries[0].divers.reverse();
      },
      (copy) => {
        copy.events.reverse();
      },
      (copy) => {
        copy.meet.startDate = "2026-05-02";
      },
      (copy) => {
        copy.events[0].entries[0].total += 0.01;
      },
    ];
    const seen = new Set([base]);
    for (const change of variants) {
      const copy = structuredClone(booklet);
      change(copy);
      seen.add(await resultsFingerprint(copy));
    }
    expect(seen.size).toBe(variants.length + 1);
  });

  test("leaves print-stamp dates out: the same undated results printed another day match", async () => {
    const text = await Bun.file(`${import.meta.dir}/fixtures/iss-booklet-print-dates.txt`).text();
    const first = parseIssBooklet(text);
    const later = parseIssBooklet(
      text.replaceAll("/03/2026", "/04/2026").replace("2026-03-16", "2026-04-16"),
    );
    expect(first.meet.startDate).toBe("2026-03-14");
    expect(later.meet.startDate).toBe("2026-04-14");
    expect(await resultsFingerprint(later)).toBe(await resultsFingerprint(first));
  });
});

describe("compareParserVersions", () => {
  test("compares numerically, not as text", () => {
    expect(compareParserVersions("1.0.0", BOOKLET_PARSER_VERSION)).toBeLessThan(0);
    expect(compareParserVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareParserVersions("2.0.0", "2.0.0")).toBe(0);
  });

  test("rejects anything that is not a dotted triple", () => {
    for (const bad of [
      "",
      "1.0",
      "1.0.0.0",
      "v1.0.0",
      "1.0.x",
      "1.-1.0",
      "99999999999999999999.0.0",
    ]) {
      expect(() => compareParserVersions(bad, "1.0.0")).toThrow();
    }
  });
});
