import { describe, expect, test } from "bun:test";
import type { BookletEvent } from "../src/domain/types.ts";
import { parseEventTitle, parseIssBooklet } from "../src/parsers/iss-booklet.ts";

async function fixture(name: string) {
  return parseIssBooklet(await Bun.file(`${import.meta.dir}/fixtures/${name}`).text());
}

function eventTitled(events: BookletEvent[], title: string): BookletEvent {
  const event = events.find((candidate) => candidate.title === title);
  if (event === undefined) throw new Error(`no event titled ${title}`);
  return event;
}

describe("parseIssBooklet on a clean booklet", () => {
  test("reads the meet name and venue from the results pages and the dates from the cover", async () => {
    const { meet } = await fixture("iss-booklet-meet.txt");
    expect(meet).toEqual({
      name: "Rencontre Exemple 2026",
      venue: "Piscine Exemple",
      startDate: "2026-02-14",
      endDate: "2026-02-15",
    });
  });

  test("keeps results events in booklet order; the start list and standings add nothing", async () => {
    const { events } = await fixture("iss-booklet-meet.txt");
    expect(events.map((event) => event.title)).toEqual([
      "Filles A - Groupe 1 M Finales",
      "Garçons B - Groupe Plate-forme Finales",
      "Filles D - Groupe 1 M Finales",
      "Femmes Junior 3 M Prélims",
      "Femmes Junior 3 M Finales",
    ]);
    const ranks = eventTitled(events, "Filles A - Groupe 1 M Finales").entries.map((e) => e.rank);
    expect(ranks).toEqual([1, 2, 3]);
  });

  test("understands every line and every dive passes the sum check", async () => {
    const { events, problems } = await fixture("iss-booklet-meet.txt");
    expect(problems).toEqual([]);
    const dives = events.flatMap((event) => event.entries.flatMap((entry) => entry.dives));
    expect(dives).toHaveLength(30);
    expect(dives.every((dive) => dive.check === "ok")).toBe(true);
  });

  test("reads the event fields and the judges panel", async () => {
    const { events } = await fixture("iss-booklet-meet.txt");
    expect(eventTitled(events, "Filles A - Groupe 1 M Finales")).toMatchObject({
      sex: "F",
      ageGroup: "A",
      apparatus: "1m",
      round: "final",
      judges: 7,
    });
    expect(eventTitled(events, "Filles D - Groupe 1 M Finales").judges).toBe(3);
  });

  test("reads rank, divers, group, club, total and the exhibition mark", async () => {
    const { events } = await fixture("iss-booklet-meet.txt");
    const [first, second] = eventTitled(events, "Garçons B - Groupe Plate-forme Finales").entries;
    expect(first).toMatchObject({
      rank: 1,
      status: "ranked",
      divers: ["TESTEUR, Damien"],
      group: "B - Groupe",
      club: "CLUBX",
      total: 107.4,
    });
    expect(second).toMatchObject({
      rank: 2,
      status: "exhibition",
      divers: ["MAQUETTE, Félix"],
      group: "B - Groupe",
      club: "CLUBY",
      total: 71.75,
    });
  });

  test("keeps an entry going across a page break", async () => {
    const { events } = await fixture("iss-booklet-meet.txt");
    const fictif = eventTitled(events, "Filles A - Groupe 1 M Finales").entries[1];
    expect(fictif.divers).toEqual(["FICTIF, Béatrice"]);
    expect(fictif.dives.map((dive) => dive.runningTotal)).toEqual([29.25, 47.1, 78.6, 112.2]);
  });

  test("reads a penalty and a dive not performed", async () => {
    const { events } = await fixture("iss-booklet-meet.txt");
    const [, fictif, modele] = eventTitled(events, "Filles A - Groupe 1 M Finales").entries;
    expect(fictif.dives[1]).toMatchObject({
      code: "103B",
      penalty: 2,
      points: 17.85,
      performed: true,
      check: "ok",
    });
    expect(modele.dives.map((dive) => dive.performed)).toEqual([true, false, true, true]);
  });

  test("reads platform heights, a 10.0 glued to the score before it, F codes and a stray dot", async () => {
    const { events } = await fixture("iss-booklet-meet.txt");
    const platform = eventTitled(events, "Garçons B - Groupe Plate-forme Finales").entries[0].dives;
    expect(platform.map((dive) => dive.height)).toEqual(["5M", "7.5M", "10M"]);
    expect(platform[1].scores).toEqual([9.0, 9.5, 10.0, 9.0, 9.5]);
    const board = eventTitled(events, "Filles D - Groupe 1 M Finales").entries[0].dives;
    expect(board.map((dive) => [dive.height, dive.code])).toEqual([
      [null, "101F"],
      [null, "201C"],
    ]);
  });

  test("lets a final start from carried prelim points, and only a final", async () => {
    const { events } = await fixture("iss-booklet-meet.txt");
    const carried = (title: string) =>
      eventTitled(events, title).entries.map((entry) => entry.carriedTotal);
    expect(carried("Femmes Junior 3 M Finales")).toEqual([82.2, 74.6]);
    expect(carried("Femmes Junior 3 M Prélims")).toEqual([0, 0]);
  });
});

describe("parseIssBooklet on a booklet with errors", () => {
  test("lists each failing line with its reason", async () => {
    const { problems } = await fixture("iss-booklet-problems.txt");
    expect(problems).toEqual([
      { line: 7, reason: "dive line without an entry" },
      { line: 8, reason: "entry total: expected 118.80, printed 100.00" },
      { line: 10, reason: "points: expected 33.60, printed 33.00" },
      { line: 11, reason: "running total: expected 89.40, printed 90.00" },
      { line: 12, reason: "panel of 4 judges has no rule" },
      { line: 13, reason: "unrecognized line" },
      { line: 14, reason: "dive line without an entry" },
      { line: 15, reason: "unrecognized line" },
      { line: 18, reason: "event title names no sex" },
      { line: 18, reason: "event printed, not imported: Relais Exemple Finales" },
    ]);
  });

  test("keeps the failing dives, marked failed, and drops an individual event with no sex", async () => {
    const { events } = await fixture("iss-booklet-problems.txt");
    expect(events.map((event) => event.title)).toEqual(["Hommes Senior 1 M Finales"]);
    expect(events[0].entries.map((entry) => entry.divers)).toEqual([["ESSAI, Éloi"]]);
    expect(events[0].entries[0].dives.map((dive) => dive.check)).toEqual([
      "ok",
      "failed",
      "failed",
      "failed",
    ]);
  });
});

describe("parseIssBooklet on synchro", () => {
  test("splits the pair into two divers and checks 9-judge dives by the synchro rule", async () => {
    const { events, problems } = await fixture("iss-booklet-synchro.txt");
    expect(problems).toEqual([]);
    expect(events[0].apparatus).toBe("synchro_3m");
    expect(events[0].entries[0].divers).toEqual(["ESQUISSE, Léa", "CROQUIS, Maude"]);
    expect(events[0].entries[0].dives.map((dive) => dive.check)).toEqual(["ok", "ok"]);
  });

  test("reports a synchro dive whose points break the rule, and checks its running total", async () => {
    const text = await Bun.file(`${import.meta.dir}/fixtures/iss-booklet-synchro.txt`).text();
    const { events, problems } = parseIssBooklet(
      text.replace("63.00      63.00", "64.00      64.00"),
    );
    expect(problems).toEqual([
      { line: 8, reason: "points: expected 63.00, printed 64.00" },
      { line: 9, reason: "running total: expected 110.80, printed 109.80" },
    ]);
    expect(events[0].entries[0].dives.map((dive) => dive.check)).toEqual(["failed", "failed"]);
  });
});

describe("parseIssBooklet on visitors", () => {
  test("reads a [V] entry first in its event and one after another entry, each with its own dives", async () => {
    const { events, problems } = await fixture("iss-booklet-visitor.txt");
    expect(problems).toEqual([]);
    expect(events).toHaveLength(1);
    const entries = events[0].entries;
    expect(entries.map((entry) => [entry.status, entry.rank, entry.divers[0]])).toEqual([
      ["visitor", 1, "VISITEUR, Vera"],
      ["ranked", 1, "EXEMPLE, Alice"],
      ["ranked", 2, "FICTIF, Béatrice"],
      ["visitor", 3, "INVITÉE, Iris"],
      ["ranked", 3, "MODÈLE, Chloé"],
    ]);
    expect(entries.map((entry) => entry.dives.map((dive) => dive.runningTotal))).toEqual([
      [46, 80.85],
      [43, 77],
      [37.8, 69],
      [34.5, 64.5],
      [29.6, 58.4],
    ]);
    expect(entries.flatMap((entry) => entry.dives).every((dive) => dive.check === "ok")).toBe(true);
  });
});

describe("parseIssBooklet on a team event", () => {
  test("reads each team, its members and who did each dive, the synchro partner included", async () => {
    const { events, problems } = await fixture("iss-booklet-team.txt");
    expect(problems).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      title: "Mixed Team Event",
      sex: "X",
      ageGroup: "",
      apparatus: "team",
      round: null,
      judges: 5,
    });
    const [first, second] = events[0].entries;
    expect(first).toMatchObject({
      rank: 1,
      status: "ranked",
      club: "CLUBX - CLUBY",
      group: "",
      total: 254.9,
      divers: ["ALPHA, Ana", "BRAVO, Ben", "CHARLIE, Cléo", "LONGUENOM-DOUBLEBARIL, MAXIMILIE"],
    });
    expect(first.dives.map((dive) => [dive.diverIndexes, dive.height, dive.code])).toEqual([
      [[0], "3M", "401B"],
      [[1], "5M", "203C"],
      [[0, 2], "3M", "201B"],
      [[3], "3M", "105B"],
      [[1], "7.5M", "405C"],
      [[2, 1], "3M", "101B"],
    ]);
    expect(second.divers).toEqual(["DELTA, Dora", "ECHO, Eli", "FOXTROT, Fay"]);
  });

  test("reads a name touching the height and a penalty, and computes the running total", async () => {
    const { events } = await fixture("iss-booklet-team.txt");
    const dives = events[0].entries[0].dives;
    expect(dives[3]).toMatchObject({ code: "105B", points: 46.8, check: "ok" });
    expect(dives[4]).toMatchObject({ code: "405C", penalty: 2, points: 35.1, check: "ok" });
    expect(dives.map((dive) => [dive.runningTotal, dive.rankAfter])).toEqual([
      [42, null],
      [82, null],
      [131, null],
      [177.8, null],
      [212.9, null],
      [254.9, null],
    ]);
  });

  test("reads a team page under a title without `Team` as a team event, and reports the title", async () => {
    const text = await Bun.file(`${import.meta.dir}/fixtures/iss-booklet-team.txt`).text();
    const { events, problems } = parseIssBooklet(
      text.replaceAll("Mixed Team Event", "Mixed Relay Event"),
    );
    expect(problems).toEqual([{ line: 9, reason: "unrecognized event title" }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ title: "Mixed Relay Event", apparatus: "team" });
    expect(events[0].entries.map((entry) => entry.club)).toEqual(["CLUBX - CLUBY", "CLUBZ"]);
  });

  test("reports a `Team` title on an individual results page and does not call it a team", async () => {
    const text = await Bun.file(`${import.meta.dir}/fixtures/iss-booklet-visitor.txt`).text();
    const { events, problems } = parseIssBooklet(
      text.replaceAll("Girls-Filles C - Group 1 M Finals", "Girls-Filles C - Group Team Event"),
    );
    expect(problems).toEqual([{ line: 9, reason: "unrecognized event title" }]);
    expect(events).toHaveLength(1);
    expect(events[0].apparatus).toBeNull();
    expect(events[0].entries.map((entry) => entry.divers[0])).toEqual([
      "VISITEUR, Vera",
      "EXEMPLE, Alice",
      "FICTIF, Béatrice",
      "INVITÉE, Iris",
      "MODÈLE, Chloé",
    ]);
  });

  test("checks a team's total against the sum of its dives", async () => {
    const text = await Bun.file(`${import.meta.dir}/fixtures/iss-booklet-team.txt`).text();
    const { problems } = parseIssBooklet(text.replace(/254\.90$/gm, "250.00"));
    expect(problems).toEqual([{ line: 41, reason: "team total: expected 254.90, printed 250.00" }]);
  });
});

describe("parseIssBooklet on a handstand event", () => {
  test("reads the title as a handstand event and scores 2-judge dives", async () => {
    const { events, problems } = await fixture("iss-booklet-handstand.txt");
    expect(problems).toEqual([]);
    expect(events[0]).toMatchObject({
      sex: "M",
      ageGroup: "C",
      apparatus: "handstand",
      round: null,
      judges: 2,
    });
    const dives = events[0].entries.flatMap((entry) => entry.dives);
    expect(dives.map((dive) => [dive.scores, dive.points, dive.check])).toEqual([
      [[10, 10], 30, "ok"],
      [[8, 7.5], 23.25, "ok"],
      [[8, 8], 24, "ok"],
      [[9.5, 9.5], 28.5, "ok"],
      [[5.5, 5], 15.75, "ok"],
      [[0, 0], 0, "ok"],
    ]);
  });
});

describe("parseIssBooklet on an event printed twice", () => {
  test("reads the repeated pages once and keeps divers tied at a rank", async () => {
    const { events, problems } = await fixture("iss-booklet-reprint.txt");
    expect(problems).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0].entries.map((entry) => [entry.line, entry.rank])).toEqual([
      [7, 1],
      [10, 2],
      [13, 2],
    ]);
    expect(events[0].entries.flatMap((entry) => entry.dives)).toHaveLength(6);
  });
});

describe("parseEventTitle", () => {
  test.each([
    [
      "Femmes C1 - Group 1 M Prelims",
      { sex: "F", ageGroup: "C1", apparatus: "1m", round: "prelim" },
    ],
    [
      "Garçons B - Group Tier II 3 M Finals",
      { sex: "M", ageGroup: "B - Group Tier II", apparatus: "3m", round: "final" },
    ],
    [
      "Filles A - Groupe Plate-forme Finales",
      { sex: "F", ageGroup: "A", apparatus: "platform", round: "final" },
    ],
    [
      "Gender inclusive Senior 1 M Finales",
      { sex: "X", ageGroup: "Senior", apparatus: "1m", round: "final" },
    ],
    [
      "Hommes Senior Synchro 10 M Finales",
      { sex: "M", ageGroup: "Senior", apparatus: "synchro_10m", round: "final" },
    ],
    ["Mixed Team Event", { sex: "X", ageGroup: "", apparatus: "team", round: null }],
    ["Boys C Handstand Event", { sex: "M", ageGroup: "C", apparatus: "handstand", round: null }],
    ["Girls D Handstand Event", { sex: "F", ageGroup: "D", apparatus: "handstand", round: null }],
    [
      "Relais Exemple Finales",
      { sex: null, ageGroup: "Relais Exemple", apparatus: null, round: "final" },
    ],
    ["Mens Open 3 M Finals", { sex: "M", ageGroup: "Open", apparatus: "3m", round: "final" }],
    [
      "Womens B - Group Tier II Platform Prelims",
      { sex: "F", ageGroup: "B - Group Tier II", apparatus: "platform", round: "prelim" },
    ],
    [
      "Garçons A - Groupe Espoir Plate-forme",
      { sex: "M", ageGroup: "A - Groupe Espoir", apparatus: "platform", round: null },
    ],
    ["Rip Contest - Preliminary", { sex: "X", ageGroup: "", apparatus: "rip", round: "prelim" }],
    ["Rip Contest - Final", { sex: "X", ageGroup: "", apparatus: "rip", round: "final" }],
    [
      "Open Other Tier II 1 M Prelims",
      { sex: null, ageGroup: "Open Other Tier II", apparatus: "1m", round: "prelim" },
    ],
    [
      "Open Senior Espoir Plate-forme Finales",
      { sex: "X", ageGroup: "Senior Espoir", apparatus: "platform", round: "final" },
    ],
    [
      "Open A - Group 3 M Synchro Prelims",
      { sex: "X", ageGroup: "A", apparatus: "synchro_3m", round: "prelim" },
    ],
    [
      "Open Open 3 M Synchro Finals",
      { sex: "X", ageGroup: "Open", apparatus: "synchro_3m", round: "final" },
    ],
    [
      "Combiné Senior Espoir Plate-forme Finales",
      { sex: "X", ageGroup: "Senior Espoir", apparatus: "platform", round: "final" },
    ],
    [
      "Combiné B - Groupe Tier I 3 M Finales",
      { sex: "X", ageGroup: "B - Groupe Tier I", apparatus: "3m", round: "final" },
    ],
  ])("%s", (title, expected) => {
    expect(parseEventTitle(title)).toEqual(expected);
  });
});

describe("parseEventTitle on bilingual titles", () => {
  test.each([
    ["Boys-Garçons C - Group 1 M Finals", "M", "C", "1m", "final"],
    ["Boys - Garçons C1 - Group Platform Finals", "M", "C1", "platform", "final"],
    ["Garçons-Boys B - Groupe 3 M Finales", "M", "B", "3m", "final"],
    ["Girls-Filles A - Group 1 M Prelims", "F", "A", "1m", "prelim"],
    ["Filles - Girls D2 - Groupe Plate-forme Finales", "F", "D2", "platform", "final"],
    ["Mens-Hommes Open 3 M Finals", "M", "Open", "3m", "final"],
    ["Hommes-Mens D1 - Group 1 M Finals", "M", "D1", "1m", "final"],
    ["Womens-Femmes B - Group Platform Prelims", "F", "B", "platform", "prelim"],
    ["Femmes-Womens Open 3 M Finals", "F", "Open", "3m", "final"],
    ["Hommes-Men 1m Final", "M", "", "1m", "final"],
    ["Femmes-Women 3m Prelim", "F", "", "3m", "prelim"],
    ["Open Mixed 3 M Synchro Finals", "X", "", "synchro_3m", "final"],
    ["Mixed Senior 1 M Finals", "X", "Senior", "1m", "final"],
    ["Boys-Garçons A Platform(e)", "M", "A", "platform", null],
    ["Boys-Garçons B 3M", "M", "B", "3m", null],
    ["Girls-Filles High Diving Haut Vol", "F", "", "high_diving", null],
    ["Boys-Garçons A High Diving Haut Vol", "M", "A", "high_diving", null],
    ["Womens High Dive Platform Prelims", "F", "", "high_diving", "prelim"],
    ["Womens High Dive Platform Finals", "F", "", "high_diving", "final"],
    ["Men`s-Hommes 1m springboard - 1m tremplin Prelim", "M", "", "1m", "prelim"],
    ["Women`s-Femmes Platform - Plateforme Final", "F", "", "platform", "final"],
    [
      "Women`s-Femmes Artistic 3m springboard - 3m tremplin artistique",
      "F",
      "Artistic",
      "3m",
      null,
    ],
    ["Mixed Team Event - Epreuve par equipe mixte Rd 1-3", "X", "", "team", "prelim"],
    ["Mixed Team Event - Epreuve par equipe mixte Rd 4", "X", "", "team", "semi"],
    ["Mixed Team Event - Epreuve par equipe mixte Rd 5", "X", "", "team", "final"],
  ] as const)("%s", (title, sex, ageGroup, apparatus, round) => {
    expect(parseEventTitle(title)).toEqual({ sex, ageGroup, apparatus, round });
  });

  test("reads a repechage round", () => {
    expect(parseEventTitle("Mens-Hommes Open 3 M Repechage")).toEqual({
      sex: "M",
      ageGroup: "Open",
      apparatus: "3m",
      round: "repechage",
    });
    expect(parseEventTitle("Womens-Femmes Open Platform Repechage")).toEqual({
      sex: "F",
      ageGroup: "Open",
      apparatus: "platform",
      round: "repechage",
    });
  });
});

describe("parseIssBooklet on a bilingual booklet", () => {
  test("reads sex, age group, apparatus and round of every bilingual title", async () => {
    const { events } = await fixture("iss-booklet-bilingual.txt");
    expect(
      events.map(({ title, sex, ageGroup, apparatus, round }) => [
        title,
        sex,
        ageGroup,
        apparatus,
        round,
      ]),
    ).toEqual([
      ["Mens-Hommes A - Group 1 M Prelims", "M", "A", "1m", "prelim"],
      ["Womens-Femmes Open 3 M Finals", "F", "Open", "3m", "final"],
      ["Boys - Garçons C1 - Group Platform Finals", "M", "C1", "platform", "final"],
      ["Garçons-Boys B - Groupe 1m Finals", "M", "B", "1m", "final"],
      ["Filles-Girls D - Groupe 3 M Finales", "F", "D", "3m", "final"],
      ["Hommes-Men 1m Final", "M", "", "1m", "final"],
      ["Femmes-Women 10m Prelim", "F", "", "platform", "prelim"],
      ["Open Mixed 3 M Synchro Finals", "X", "", "synchro_3m", "final"],
      ["Mens-Hommes B - Group 3 M Finals", "M", "B", "3m", "final"],
      ["Womens-Femmes A - Group 3 M Finals", "F", "A", "3m", "final"],
    ]);
  });

  test("takes the English header on either side of the French one, and both footers, as page furniture", async () => {
    const text = await Bun.file(`${import.meta.dir}/fixtures/iss-booklet-bilingual.txt`).text();
    const { events, problems, meet } = parseIssBooklet(text);
    expect(meet.name).toBe("Championnat Exemple Bilingue 2026");
    expect(meet.venue).toBe("Piscine Exemple, Ville Fictive");
    expect(events.every((event) => event.entries.length === 1)).toBe(true);
    const lines = text.split("\n");
    const surprise = lines.findIndex((line) => line.startsWith("SURPRISE")) + 1;
    // The unknown body line, an English header away from the header block, and the empty team page.
    expect(problems).toEqual([
      {
        line: lineOf(text, "Mixed Team Event"),
        reason: "event printed, not imported: Mixed Team Event",
      },
      { line: surprise, reason: "unrecognized line" },
      { line: surprise + 1, reason: "unrecognized line" },
    ]);
  });

  test("reads an English-only page; a team page with no entries is reported as printed, not imported", async () => {
    const { events } = await fixture("iss-booklet-bilingual.txt");
    const english = eventTitled(events, "Mens-Hommes B - Group 3 M Finals");
    expect(english.entries.map((entry) => entry.divers)).toEqual([["ANGLAIS, Aaron"]]);
    expect(english.judges).toBe(7);
    expect(events.map((event) => event.title)).not.toContain("Mixed Team Event");
  });
});

async function fixtureText(name: string): Promise<string> {
  return Bun.file(`${import.meta.dir}/fixtures/${name}`).text();
}

/** 1-based number of the first line holding `needle`. */
function lineOf(text: string, needle: string): number {
  return text.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

describe("parseIssBooklet on an English-only booklet", () => {
  test("reads the English header alone, the ISS MMS footer and the PANEL line as page furniture", async () => {
    const text = await fixtureText("iss-booklet-english.txt");
    const { meet, events, problems } = parseIssBooklet(text);
    expect(meet).toEqual({
      name: "2026 Example Spring Provincials",
      venue: "Example Pool, Fictive City",
      startDate: "2026-05-15",
      endDate: "2026-05-17",
    });
    expect(
      events.map(({ title, sex, ageGroup, apparatus, round, judges }) => [
        title,
        sex,
        ageGroup,
        apparatus,
        round,
        judges,
      ]),
    ).toEqual([
      ["Womens A - Group 1 M Prelims", "F", "A", "1m", "prelim", 5],
      ["Mens Open Platform Finals", "M", "Open", "platform", "final", 5],
    ]);
    // The event with no sex (two problems on its title line) and the page of another meet.
    expect(problems).toEqual([
      { line: lineOf(text, "Open Other Tier II"), reason: "event title names no sex" },
      {
        line: lineOf(text, "Open Other Tier II"),
        reason: "event printed, not imported: Open Other Tier II 1 M Prelims",
      },
      { line: lineOf(text, "2025 Other Summer Provincials"), reason: "page of another meet" },
    ]);
    const names = events.flatMap((event) => event.entries.flatMap((entry) => entry.divers));
    expect(names).toEqual(["EXEMPLE, Alice", "FICTIF, Béatrice", "MODÈLE, Hugo"]);
  });

  test("reads H codes, a backtick, a letter O for zero, a DD of `1.` and a blank DD", async () => {
    const { events } = await fixture("iss-booklet-english.txt");
    const [alice, beatrice] = events[0].entries;
    expect(alice.dives.map((dive) => [dive.code, dive.dd, dive.points, dive.check])).toEqual([
      ["201B", 1.6, 40, "ok"],
      ["H100A", 1.8, 40.5, "ok"],
      ["103C", 1.6, 32.8, "ok"],
    ]);
    expect(
      beatrice.dives.map((dive) => [dive.height, dive.code, dive.dd, dive.scores, dive.performed]),
    ).toEqual([
      [null, "001B", 1, [7, 7.5, 7, 6.5, 7], true],
      [null, "001B", 1, [6, 5.5, 5.5, 5.5, 5], true],
      ["3M", "001B", 0, [0, 0, 0, 0, 0], false],
    ]);
    expect(beatrice.dives.every((dive) => dive.check === "ok")).toBe(true);
  });

  test("reads not-performed lines with no code as no dive, and checks their running total", async () => {
    const text = await fixtureText("iss-booklet-english.txt");
    const { events } = parseIssBooklet(text);
    expect(events[1].entries[0].dives.map((dive) => dive.code)).toEqual(["107B"]);
    const moved = text.replace(/(Not\s+0\.0 0\.0 0\.0\s+0\.00\s+)37\.50/, "$140.00");
    expect(parseIssBooklet(moved).problems).toContainEqual({
      line: lineOf(text, "Not "),
      reason: "running total: expected 37.50, printed 40.00",
    });
  });

  test("reports two dive codes outside a synchro event", async () => {
    const text = await fixtureText("iss-booklet-english.txt");
    const { problems } = parseIssBooklet(text.replace("201B    1.6", "201B 103B 1.6"));
    expect(problems).toContainEqual({
      line: lineOf(text, "201B    1.6"),
      reason: "unrecognized line",
    });
  });
});

describe("parseIssBooklet on points-only dive lines", () => {
  test("reads printed ranks and computes totals for points-only dives", async () => {
    const { meet, events, problems } = await fixture("iss-booklet-points-only.txt");
    expect(problems).toEqual([]);
    // A page top of title and meet: no venue.
    expect(meet).toEqual({
      name: "Espoir Exemple 2026",
      venue: "",
      startDate: "2026-02-14",
      endDate: "2026-02-15",
    });
    const [girls, boys] = events;
    expect(girls).toMatchObject({
      sex: "F",
      ageGroup: "A - Groupe Espoir",
      apparatus: "1m",
      round: "prelim",
    });
    // The standings page adds no entries; the second entry goes on across a page break.
    expect(
      girls.entries.map((entry) => [
        entry.divers[0],
        entry.total,
        entry.dives.map((dive) => [dive.points, dive.runningTotal, dive.rankAfter]),
      ]),
    ).toEqual([
      [
        "EXEMPLE, Alice",
        69.25,
        [
          [31.45, 31.45, null],
          [37.8, 69.25, null],
        ],
      ],
      [
        "FICTIF, Béatrice",
        44.2,
        [
          [23.8, 23.8, null],
          [0, 23.8, null],
          [20.4, 44.2, null],
        ],
      ],
      [
        "MODÈLE, Chloé",
        48.45,
        [
          [25.2, 25.2, null],
          [23.25, 48.45, null],
        ],
      ],
    ]);
    const beatrice = girls.entries[1];
    expect(beatrice.dives[1]).toMatchObject({ code: "201C", performed: false });
    expect(beatrice.dives[2]).toMatchObject({ penalty: 2, check: "ok" });
    expect(boys).toMatchObject({
      ageGroup: "A - Groupe Espoir",
      apparatus: "platform",
      round: null,
    });
    expect(
      boys.entries[0].dives.map((dive) => [dive.height, dive.scores.length, dive.points]),
    ).toEqual([
      ["5M", 7, 91.8],
      ["7.5M", 7, 46.2],
    ]);
    const checks = events.flatMap((event) => event.entries.flatMap((entry) => entry.dives));
    expect(checks.every((dive) => dive.check === "ok")).toBe(true);

    // Points-only dives with no gap before 10.0; the first prints a penalty, total and rank.
    const compact = [
      "Filles A - Groupe 1 M Finales",
      "MeetX",
      "PiscineX",
      "Ex. Rank Name",
      "1. ZORBLE, Niva   A - Groupe   CLUBX   78.00",
      "401B 2.0 5.010.0 6.0   36.00 -1   36.00 (1)",
      "401B 2.0 5.010.0 6.0   42.00",
    ].join("\n");
    const parsed = parseIssBooklet(compact);
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0].entries).toHaveLength(1);
    expect(parsed.problems).toEqual([]);
    const compactDives = parsed.events[0].entries[0].dives;
    expect(compactDives).toHaveLength(2);
    expect(compactDives.map((dive) => dive.scores)).toEqual([
      [5, 10, 6],
      [5, 10, 6],
    ]);
    expect(compactDives.map((dive) => dive.penalty)).toEqual([1, 0]);
    expect(compactDives.map((dive) => dive.points)).toEqual([36, 42]);
    expect(compactDives.map((dive) => dive.runningTotal)).toEqual([36, 78]);
    expect(compactDives.map((dive) => dive.rankAfter)).toEqual([1, null]);
    console.log(
      `CHECK A1 dive-scores events=${parsed.events.length} entries=${parsed.events[0].entries.length} dives=${compactDives.length} problems=${parsed.problems.length} scores=${compactDives.map((dive) => dive.scores.join(",")).join("|")} penalties=${compactDives.map((dive) => dive.penalty).join(",")} points=${compactDives.map((dive) => dive.points.toFixed(2)).join(",")} totals=${compactDives.map((dive) => dive.runningTotal.toFixed(2)).join(",")} ranks=${compactDives.map((dive) => dive.rankAfter ?? "null").join(",")}`,
    );
  });

  test("joins a dive code wrapped onto its own line with the line after it", async () => {
    const text = await fixtureText("iss-booklet-points-only.txt");
    const { events } = parseIssBooklet(text);
    expect(events[0].entries[1].dives[0]).toMatchObject({
      line: lineOf(text, "       401B"),
      code: "401B",
      dd: 1.4,
      points: 23.8,
    });
  });

  test("checks the entry total against the sum of the points", async () => {
    const text = await fixtureText("iss-booklet-points-only.txt");
    const wrong = text.replaceAll("44.20\n", "44.25\n");
    const results = text.split("\n").findLastIndex((line) => line.includes("FICTIF, Béatrice")) + 1;
    expect(parseIssBooklet(wrong).problems).toEqual([
      { line: results, reason: "entry total: expected 44.20, printed 44.25" },
    ]);
  });
});

describe("parseIssBooklet on synchro pairs printed on two lines", () => {
  test("reads both divers, the pair's club and the 9-judge dives", async () => {
    const { events, problems } = await fixture("iss-booklet-synchro-pairs.txt");
    expect(problems).toEqual([]);
    const [men, women] = events;
    expect(men).toMatchObject({ apparatus: "synchro_3m", round: "final", judges: 9 });
    // The standings page adds no entries.
    expect(men.entries.map((entry) => [entry.rank, entry.divers, entry.group, entry.club])).toEqual(
      [
        [1, ["HIBOU, Léo", "CHOUETTE, Noé"], "", ""],
        [2, ["LAPIN, Marc", "RENARD, Élie"], "", "CLUBX"],
      ],
    );
    expect(
      men.entries[1].dives.map((dive) => [
        dive.code,
        dive.penalty,
        dive.points,
        dive.runningTotal,
        dive.rankAfter,
        dive.check,
      ]),
    ).toEqual([
      ["401B", 0, 48.6, 48.6, null, "ok"],
      ["5253B", 2, 52.8, 101.4, null, "ok"],
    ]);
    expect(women.entries.map((entry) => [entry.divers, entry.club])).toEqual([
      [["TREMBLE, Zoé", "PIVOINE, Jade"], "CLUBX"],
      [["ROSE, Iris", "LILAS, Ève"], "CLUBY"],
    ]);
  });

  test("reads two codes, 7-judge dives and not-performed dives, and skips an empty slot", async () => {
    const { events } = await fixture("iss-booklet-synchro-pairs.txt");
    const [pair, zeros] = events[1].entries;
    expect(
      pair.dives.map((dive) => [dive.code, dive.scores.length, dive.points, dive.check]),
    ).toEqual([
      ["401C/201B", 7, 33.6, "ok"],
      ["401B", 7, 49.8, "ok"],
    ]);
    expect(zeros.dives.map((dive) => [dive.performed, dive.check])).toEqual([
      [false, "ok"],
      [false, "ok"],
    ]);
    expect(events[1].entries).toHaveLength(2);
  });

  test("checks the pair's total against the sum of its points", async () => {
    const text = await fixtureText("iss-booklet-synchro-pairs.txt");
    const { problems } = parseIssBooklet(text.replaceAll(/101\.40$/gm, "101.45"));
    const results = text.split("\n").findLastIndex((line) => line.includes("LAPIN, Marc")) + 1;
    expect(problems).toEqual([
      { line: results, reason: "entry total: expected 101.40, printed 101.45" },
    ]);
  });
});

describe("parseIssBooklet on entries printed without a group", () => {
  test("splits name and club at a wide gap or at the full name width", async () => {
    const { events, problems } = await fixture("iss-booklet-no-group.txt");
    expect(problems).toEqual([]);
    expect(
      events.map(({ sex, ageGroup, apparatus, round, entries }) => [
        sex,
        ageGroup,
        apparatus,
        round,
        entries.map((entry) => [entry.divers, entry.group, entry.club, entry.carriedTotal]),
      ]),
    ).toEqual([
      [
        "M",
        "",
        "1m",
        "prelim",
        [
          [["ROY, Félix"], "", "TEAM EXAMPLE", 0],
          [["LONGUENOM-DOUBLEBARIL, MAXIM"], "", "TEAM EXAMPLE", 0],
        ],
      ],
      [
        "M",
        "A",
        "3m",
        "final",
        [
          [["ESSAI, Zoé"], "", "CLUBX", 202.5],
          [["FICTIVENOM-EXEMPLE, JEAN-LUC"], "", "CLUBA,CLUBB,THE TEAM ON", 200],
        ],
      ],
    ]);
    const dives = events.flatMap((event) => event.entries.flatMap((entry) => entry.dives));
    expect(dives.every((dive) => dive.check === "ok")).toBe(true);
  });

  test("reports a line whose name and club it cannot tell apart", async () => {
    const text = await fixtureText("iss-booklet-no-group.txt");
    const { problems } = parseIssBooklet(
      text.replace("ROY, Félix                    TEAM EXAMPLE", "ROY, Félix TEAM EXAMPLE"),
    );
    const at = lineOf(text, "ROY, Félix");
    expect(problems).toEqual([
      { line: at, reason: "unrecognized line" },
      { line: at + 1, reason: "dive line without an entry" },
      { line: at + 2, reason: "dive line without an entry" },
    ]);
  });

  test("reads two letters that look like a sex and a group (`MA`, `FC`) as the club", async () => {
    const text = (await fixtureText("iss-booklet-no-group.txt"))
      .replace("ROY, Félix                    TEAM EXAMPLE", "ROY, Félix                    MA")
      .replace(
        "ESSAI, Zoé                           CLUBX",
        "ESSAI, Zoé                           FC",
      );
    const { events, problems } = parseIssBooklet(text);
    expect(problems).toEqual([]);
    expect(
      events.map((event) => event.entries.map((entry) => [entry.divers, entry.group, entry.club])),
    ).toEqual([
      [
        [["ROY, Félix"], "", "MA"],
        [["LONGUENOM-DOUBLEBARIL, MAXIM"], "", "TEAM EXAMPLE"],
      ],
      [
        [["ESSAI, Zoé"], "", "FC"],
        [["FICTIVENOM-EXEMPLE, JEAN-LUC"], "", "CLUBA,CLUBB,THE TEAM ON"],
      ],
    ]);
  });
});

describe("parseIssBooklet on a high diving event", () => {
  test("reads the high diving kind with 7-judge points-only dives", async () => {
    const { events, problems } = await fixture("iss-booklet-high-diving.txt");
    expect(problems).toEqual([]);
    expect(events[0]).toMatchObject({
      sex: "F",
      ageGroup: "",
      apparatus: "high_diving",
      round: null,
      judges: null,
    });
    const dives = events[0].entries.flatMap((entry) => entry.dives);
    expect(dives.map((dive) => dive.height)).toEqual([
      "20M",
      "15M",
      "12M",
      "20M",
      "15M",
      "12M",
      "15M",
      "20M",
    ]);
    expect(dives.every((dive) => dive.check === "ok")).toBe(true);
    expect(events[0].entries.map((entry) => entry.dives.at(-1)?.runningTotal)).toEqual([
      224.25, 182.2,
    ]);
  });

  test("reads the Nations Challenge high dive event: group High Dive, 3 judges (1.11.0)", async () => {
    const { events, problems } = await fixture("iss-booklet-high-dive.txt");
    expect(problems).toEqual([]);
    expect(
      events.map((event) => [
        event.sex,
        event.ageGroup,
        event.apparatus,
        event.round,
        event.judges,
      ]),
    ).toEqual([
      ["F", "", "high_diving", "prelim", 3],
      ["F", "", "high_diving", "final", 3],
    ]);
    for (const event of events) {
      expect(event.entries.map((entry) => [entry.divers, entry.group, entry.club])).toEqual([
        [["EXEMPLE, Alice"], "High Dive", "CAN"],
        [["FICTIF, Béatrice"], "High Dive", "RSA"],
      ]);
    }
    expect(events.map((event) => event.entries.map((entry) => entry.total))).toEqual([
      [134.6, 128.3],
      [338.6, 271.6],
    ]);
    expect(events[1].entries.map((entry) => entry.carriedTotal)).toEqual([0, 0]);
    const dives = events.flatMap((event) => event.entries.flatMap((entry) => entry.dives));
    expect(dives).toHaveLength(16);
    expect(dives.every((dive) => dive.height === "20M" && dive.check === "ok")).toBe(true);
    expect(
      events.map((event) =>
        event.entries.map((entry) => entry.dives.map((dive) => dive.performed)),
      ),
    ).toEqual([
      [
        [true, true, false, false],
        [true, true, false, false],
      ],
      [
        [true, true, true, true],
        [true, true, true, true],
      ],
    ]);
  });
});

describe("parseIssBooklet on a rip contest", () => {
  test("reads the rip kind, sex X, the round, and scores every judge", async () => {
    const { events, problems } = await fixture("iss-booklet-rip.txt");
    expect(problems).toEqual([]);
    expect(
      events.map(({ sex, ageGroup, apparatus, round }) => [sex, ageGroup, apparatus, round]),
    ).toEqual([
      ["X", "", "rip", "prelim"],
      ["X", "", "rip", "final"],
    ]);
    const dives = events.flatMap((event) => event.entries.flatMap((entry) => entry.dives));
    expect(dives.map((dive) => [dive.points, dive.performed, dive.check])).toEqual([
      [56.4, true, "ok"],
      [37.2, true, "ok"],
      [0, false, "ok"],
      [48.6, true, "ok"],
    ]);
  });

  test("fails a rip dive printed with the drop-one-at-each-end value", async () => {
    const text = await fixtureText("iss-booklet-rip.txt");
    const { problems } = parseIssBooklet(text.replaceAll("56.40", "57.00"));
    expect(problems).toEqual([
      {
        line: lineOf(text, "9.5 9.5 9.0 9.5 9.5"),
        reason: "points: expected 56.40, printed 57.00",
      },
    ]);
  });
});

describe("parseIssBooklet on a booklet with no cover dates", () => {
  // A cover page as the booklet's first page: the first and last day on their own lines.
  const cover = ["Livret des résultats", "", "  2026-03-13", "  à", "  2026-03-15", ""].join("\n");

  test("takes the first and last day of the timetable rows", async () => {
    const { meet, events, problems } = await fixture("iss-booklet-timetable.txt");
    expect(problems).toEqual([]);
    expect(events).toHaveLength(1);
    expect(meet).toEqual({
      name: "Championnat Fictif 2026",
      venue: "Piscine Fictive",
      startDate: "2026-03-06",
      endDate: "2026-03-08",
    });
  });

  test("takes the first and last print stamp of the results pages, not of the roster", async () => {
    const { meet, events, problems } = await fixture("iss-booklet-print-dates.txt");
    expect(problems).toEqual([]);
    expect(events).toHaveLength(3);
    // Results pages print 15/03/2026, 14/03/2026 and 2026-03-16; the roster page 20/03/2026.
    expect(meet).toMatchObject({
      startDate: "2026-03-14",
      endDate: "2026-03-16",
      datesFromPrintStamps: true,
    });
  });

  test("keeps the cover dates when the booklet prints them", async () => {
    for (const name of ["iss-booklet-timetable.txt", "iss-booklet-print-dates.txt"]) {
      const { meet } = parseIssBooklet(`${cover}\n\f${await fixtureText(name)}`);
      expect(meet).toMatchObject({ startDate: "2026-03-13", endDate: "2026-03-15" });
    }
  });
});

describe("parseIssBooklet on finals that carry prelim points", () => {
  test("works out the carry from the prelim: all of it, its first dives, half of it", async () => {
    const text = await fixtureText("iss-booklet-carried-points.txt");
    const { events, problems } = parseIssBooklet(text);
    const final = eventTitled(events, "Filles Junior 1 M Finales");
    expect(final.entries.map((entry) => entry.carriedTotal)).toEqual([81, 60.9, 33.75, 0]);
    expect(final.entries.slice(0, 3).map((entry) => entry.dives.at(-1)?.runningTotal)).toEqual([
      136.8, 126, 80.25,
    ]);
    expect(final.entries[0].dives[0].runningTotal).toBe(106.2);
    const prelim = eventTitled(events, "Filles Junior 1 M Prélims");
    expect(prelim.entries.every((entry) => entry.carriedTotal === 0)).toBe(true);
    expect(problems).toEqual([
      {
        // The printed total 47.20 appears only on the final entry's line.
        line: lineOf(text, "47.20"),
        reason: "carried points not explained: dives 37.20, printed 47.20",
      },
    ]);
  });

  test("keeps the entry total check when the booklet has no prelim of the final's group", async () => {
    const text = (await fixtureText("iss-booklet-carried-points.txt")).replace(
      "Filles Junior 1 M Prélims",
      "Filles Senior 1 M Prélims",
    );
    const { events, problems } = parseIssBooklet(text);
    const final = eventTitled(events, "Filles Junior 1 M Finales");
    expect(final.entries.every((entry) => entry.carriedTotal === 0)).toBe(true);
    expect(problems.map((problem) => problem.reason)).toEqual([
      "entry total: expected 55.80, printed 136.80",
      "entry total: expected 65.10, printed 126.00",
      "entry total: expected 46.50, printed 80.25",
      "entry total: expected 37.20, printed 47.20",
    ]);
  });
});

describe("parseIssBooklet on damaged dive lines", () => {
  const booklet = (round: string, total: string, ...dives: string[]) =>
    parseIssBooklet(
      [
        `Filles A - Groupe 1 M ${round}`,
        "Rencontre Test 2026",
        "Piscine Test",
        " Ex. Range Nom                                    Groupe           Club                                Total",
        "",
        `     1.   ${"ALPHAX, Anna".padEnd(36)}A - Groupe       CLUBX                              ${total}`,
        ...dives,
      ].join("\n"),
    );
  const scored = "401B    1.5           5.0 5.0 5.0                               22.50";
  const failed = "5132A .               0.0 0.0 0.0                                0.00";

  test("reads a code with no position letter and a first score glued to the DD", () => {
    const { events, problems } = booklet(
      "Finales",
      "45.00",
      "                   5221    1.5           5.0 5.0 5.0                               22.50      22.50 (1)",
      "                   401B    1.55.0 5.0 5.0                                          22.50      45.00 (1)",
    );
    expect(problems).toEqual([]);
    expect(events[0].entries[0].dives).toMatchObject([
      { code: "5221", dd: 1.5, scores: [5, 5, 5], check: "ok" },
      { code: "401B", dd: 1.5, scores: [5, 5, 5], check: "ok" },
    ]);
  });

  test("reads a scoreless dive with a dot for its DD, a cut code included", () => {
    const { events, problems } = booklet(
      "Finales",
      "22.50",
      `                   ${scored}      22.50 (1)`,
      `                   ${failed}      22.50 (1)`,
      "                   31B   .               0.0 0.0 0.0                                0.00      22.50 (1)",
    );
    expect(problems).toEqual([]);
    expect(events[0].entries[0].dives.slice(1)).toMatchObject([
      { code: "5132A", dd: 0, scores: [0, 0, 0], performed: false, check: "skipped" },
      { code: "31B", dd: 0, scores: [0, 0, 0], performed: false, check: "skipped" },
    ]);
  });

  test("checks the running total of a dive with a dot for its DD, and a final's carry", () => {
    const moved = booklet(
      "Finales",
      "22.50",
      `                   ${scored}      22.50 (1)`,
      `                   ${failed}      30.00 (1)`,
    );
    expect(moved.problems.map((problem) => problem.reason)).toContain(
      "running total: expected 22.50, printed 30.00",
    );
    expect(moved.events[0].entries[0].dives[1].check).toBe("failed");

    const carried = booklet(
      "Finales",
      "103.50",
      `                   ${failed}      81.00 (1)`,
      `                   ${scored}     103.50 (1)`,
    );
    expect(carried.problems).toEqual([]);
    expect(carried.events[0].entries[0].carriedTotal).toBe(81);
  });
});

describe("parseIssBooklet on open, mixed and team events", () => {
  test("reads Open titles, the Mixed group and the E letter; skips a relay of team names", async () => {
    const text = await fixtureText("iss-booklet-open-and-mixed.txt");
    const { events, problems } = parseIssBooklet(text);
    const open = eventTitled(events, "Open Senior 3 M Finales");
    expect(open).toMatchObject({ sex: "X", ageGroup: "Senior" });
    expect(open.entries).toHaveLength(2);
    const synchro = eventTitled(events, "Open Open 3 M Synchro Finals");
    expect(synchro).toMatchObject({ sex: "X", apparatus: "synchro_3m" });
    expect(synchro.entries.flatMap((entry) => entry.dives.map((dive) => dive.check))).toEqual([
      "ok",
      "ok",
    ]);
    const [high] = eventTitled(events, "Open Mixed High Diving Prelims").entries;
    expect(high).toMatchObject({ group: "Mixed", club: "CLUBZ", total: 99.55 });
    expect(high.dives.map((dive) => dive.code)).toEqual(["412C", "202E"]);
    expect(events.map((event) => event.title)).not.toContain("Garçons Mixe Plate-forme Prélims");
    expect(events.flatMap((event) => event.entries.flatMap((entry) => entry.divers))).not.toContain(
      "LES SAUTEURS, FOUS",
    );
    expect(problems).toEqual([
      {
        line: lineOf(text, "Open Open 3 M Synchro Finals"),
        reason: "synchro event scored with the individual rule",
      },
      {
        line: lineOf(text, "Garçons Mixe Plate-forme Prélims"),
        reason: "team event skipped: Garçons Mixe Plate-forme Prélims",
      },
      {
        line: lineOf(text, "Garçons Mixe Plate-forme Prélims"),
        reason: "event printed, not imported: Garçons Mixe Plate-forme Prélims",
      },
    ]);
  });

  test("reads an individual event whose divers are printed without a first name", async () => {
    const text = (await fixtureText("iss-booklet-points-only.txt"))
      .replaceAll("EXEMPLE, Alice", "EXEMPLE")
      .replaceAll("FICTIF, Béatrice", "FICTIF,");
    const { events, problems } = parseIssBooklet(text);
    expect(problems).toEqual([]);
    expect(
      eventTitled(events, "Filles A - Groupe Espoir 1 M Prélims").entries.map(
        (entry) => entry.divers,
      ),
    ).toEqual([["EXEMPLE"], ["FICTIF,"], ["MODÈLE, Chloé"]]);
  });
});

describe("parseIssBooklet on slots printed without names", () => {
  test("skips the Nom and Name slots with one problem and keeps the named pair", async () => {
    const text = await fixtureText("iss-booklet-placeholders.txt");
    const { events, problems } = parseIssBooklet(text);
    expect(events).toHaveLength(1);
    expect(events[0].entries).toHaveLength(1);
    expect(events[0].entries[0].divers).toEqual(["TREMBLE, Zoé", "PIVOINE, Jade"]);
    expect(events[0].entries[0].dives).toHaveLength(2);
    expect(problems).toEqual([
      {
        line: lineOf(text, "Gender inclusive 3 M Synchro Finales"),
        reason: "2 entries without names skipped",
      },
    ]);
  });
});

describe("parseIssBooklet on an all-zero copy of a final page", () => {
  test("drops the zero copy and keeps the performed entry", async () => {
    const { events, problems } = await fixture("iss-booklet-zero-copy.txt");
    expect(events).toHaveLength(1);
    expect(events[0].entries).toHaveLength(1);
    expect(events[0].entries[0].total).toBe(52.2);
    expect(events[0].entries[0].dives.filter((dive) => dive.performed)).toHaveLength(2);
    expect(problems).toEqual([]);
  });
});

describe("parseIssBooklet on score sheets printed unfilled", () => {
  test("an event with no sheet filled in reads the results page's rows, not the blank sheets", async () => {
    const { events, problems } = await fixture("iss-booklet-blank-sheets.txt");
    const event = eventTitled(events, "Filles B - Groupe 3 M Finales");
    expect(
      event.entries.map((entry) => [entry.rank, entry.divers, entry.total, entry.dives.length]),
    ).toEqual([
      [1, ["MODÈLE, Denise"], 210.4, 0],
      [2, ["GABARIT, Émilie"], 205, 0],
      [3, ["CALQUE, Félicie"], 198.15, 0],
    ]);
  });

  test("a blank sheet among filled ones leaves that diver's results row", async () => {
    const { events } = await fixture("iss-booklet-blank-sheets.txt");
    const event = eventTitled(events, "Hommes B - Groupe 3 M Finales");
    expect(event.entries.map((entry) => [entry.divers, entry.total, entry.dives.length])).toEqual([
      [["ÉPREUVE, Hugo"], 47.1, 0],
      [["ESSAI, Éloi"], 52.2, 2],
    ]);
  });

  test("an event with no result printed, blank sheets or rows of 0.00, is left out and reported", async () => {
    const text = await fixtureText("iss-booklet-blank-sheets.txt");
    const { events, problems } = parseIssBooklet(text);
    expect(events.map((event) => event.title)).toEqual([
      "Filles B - Groupe 3 M Finales",
      "Hommes B - Groupe 3 M Finales",
    ]);
    expect(problems).toEqual(
      ["Filles C - Groupe 1 M Finales", "Garçons C - Groupe 1 M Finales"].map((title) => ({
        line: lineOf(text, title),
        reason: `event printed, not imported: ${title}`,
      })),
    );
  });
});

describe("parseIssBooklet on `Combiné` rankings", () => {
  test("drops a ranking that repeats the women's and men's events of its group and apparatus", async () => {
    const { events, problems } = await fixture("iss-booklet-combine.txt");
    expect(events.map((event) => event.title)).not.toContain("Combiné B - Groupe 3 M Finales");
    expect(problems).toEqual([]);
  });

  test("drops a ranking that copies a women's event with all-zero totals", async () => {
    const { events } = await fixture("iss-booklet-combine.txt");
    expect(events.map((event) => event.title)).not.toContain("Combiné C - Groupe 1 M Finales");
  });

  test("reads a ranking with no women's or men's event on its apparatus as a mixed event", async () => {
    const { events } = await fixture("iss-booklet-combine.txt");
    const combined = eventTitled(events, "Combiné Senior Plate-forme Finales");
    expect(combined).toMatchObject({
      sex: "X",
      ageGroup: "Senior",
      apparatus: "platform",
      round: "final",
    });
    expect(combined.entries.map((entry) => [entry.rank, entry.divers, entry.total])).toEqual([
      [1, ["MAQUETTE, Félix"], 101.55],
      [2, ["GABARIT, Gaëlle"], 93.9],
      [3, ["ÉBAUCHE, Hélène"], 80.4],
    ]);
    const dives = combined.entries.flatMap((entry) => entry.dives);
    expect(dives.every((dive) => dive.check === "ok")).toBe(true);
  });

  test("reads each diver's result on an apparatus once", async () => {
    const { events } = await fixture("iss-booklet-combine.txt");
    expect(events.map((event) => event.title)).toEqual([
      "Femmes B - Groupe 3 M Finales",
      "Hommes B - Groupe 3 M Finales",
      "Femmes C - Groupe 1 M Finales",
      "Femmes Senior 1 M Finales",
      "Combiné Senior Plate-forme Finales",
    ]);
    const results = events.flatMap((event) =>
      event.entries.map((entry) => `${event.apparatus} ${entry.divers.join(" / ")}`),
    );
    expect(results).toHaveLength(8);
    expect(new Set(results).size).toBe(results.length);
  });
});

describe("parseIssBooklet on older ISS layouts", () => {
  test("understands every line of the older booklet and every dive passes the sum check", async () => {
    const { events, problems } = await fixture("iss-booklet-archive.txt");
    expect(problems).toEqual([]);
    const dives = events.flatMap((event) => event.entries.flatMap((entry) => entry.dives));
    expect(dives).toHaveLength(20);
    expect(dives.every((dive) => dive.check === "ok")).toBe(true);
  });

  test("reads a group printed as a bare letter or `Autre`, and keeps a middle initial in the name", async () => {
    const { events } = await fixture("iss-booklet-archive.txt");
    const entries = eventTitled(events, "Femmes B - Groupe 1 M Prélims").entries;
    expect(entries.map((entry) => [entry.rank, entry.divers, entry.group, entry.club])).toEqual([
      [1, ["ESSAI, Éloïse"], "B", "EXA"],
      [2, ["FICTIF, Jeanne A"], "B", "EXB"],
      [3, ["MODÈLE, Chloé"], "Autre", "EXA"],
    ]);
  });

  test("reads a dive line ending in Balk as a penalty of 2 taken off each counted score", async () => {
    const { events } = await fixture("iss-booklet-archive.txt");
    const essai = eventTitled(events, "Femmes B - Groupe 1 M Prélims").entries[0];
    expect(essai.dives[2]).toMatchObject({
      code: "401C",
      penalty: 2,
      points: 12.35,
      performed: true,
      check: "ok",
    });
    expect(essai.dives.at(-1)?.runningTotal).toBe(71);
  });

  test("skips a print stamp alone on its line and still dates the booklet by it", async () => {
    const text = await fixtureText("iss-booklet-archive.txt");
    const stamp = lineOf(text, "Printed/Imprimé: 03/11/2012 8:46:45 AM");
    expect(parseIssBooklet(text).problems.filter((problem) => problem.line === stamp)).toEqual([]);
    // With no cover, the dates come from the print stamps, the one alone on its line included.
    const { meet } = parseIssBooklet(text.slice(text.indexOf("\f") + 1));
    expect(meet).toMatchObject({
      startDate: "2012-11-03",
      endDate: "2012-11-04",
      datesFromPrintStamps: true,
    });
  });

  test("skips `PANEL A` printed alone above the referee", async () => {
    const text = await fixtureText("iss-booklet-archive.txt");
    const panel = lineOf(text, " PANEL A");
    expect(parseIssBooklet(text).problems.filter((problem) => problem.line === panel)).toEqual([]);
  });

  test("skips the DV Scoring Manager credit like the ISS footer", async () => {
    const text = await fixtureText("iss-booklet-archive.txt");
    const credit = lineOf(text, "Created using the DV Scoring Manager software");
    expect(parseIssBooklet(text).problems.filter((problem) => problem.line === credit)).toEqual([]);
  });

  test("joins a platform height printed alone to the dive on the next line", async () => {
    const text = await fixtureText("iss-booklet-archive.txt");
    const { events, problems } = parseIssBooklet(text);
    const essai = eventTitled(events, "Hommes A - Groupe Plate-forme").entries[0];
    const height = lineOf(text, "                                    10M");
    expect(essai.dives.map((dive) => [dive.line, dive.height, dive.code])).toEqual([
      [height, "10M", "107B"],
      [lineOf(text, "7.5M  205C"), "7.5M", "205C"],
    ]);
    expect(problems.filter((problem) => problem.line === height)).toEqual([]);
  });

  test("reads a synchro pair printed on one line: cut at the name width, or before a wide gap", async () => {
    const { events } = await fixture("iss-booklet-archive.txt");
    const synchro = eventTitled(events, "Femmes Open 3 M Synchro Finales");
    expect(synchro.entries.map((entry) => [entry.rank, entry.divers, entry.club])).toEqual([
      [1, ["LONGUENOM-ESSAI, Éloïse", "EXEMPLAIRE, Bé"], "EXA"],
      [2, ["MODÈLE, Chloé", "TRESLONGNOM-EXEMPLAIRE,"], "EXB"],
      [3, ["CROQUIS, Zoé", "FICTIF, Béatrice"], "EXC"],
    ]);
    expect(synchro.entries.every((entry) => entry.dives.length === 2)).toBe(true);
  });

  test("takes an event titled with no round word as the prelim a final carries points from", async () => {
    const { events, problems } = await fixture("iss-booklet-archive.txt");
    const final = eventTitled(events, "Hommes A - Groupe Plate-forme Finales");
    expect(final.entries.map((entry) => entry.carriedTotal)).toEqual([113.4, 58.8]);
    expect(final.entries.map((entry) => entry.dives.at(-1)?.runningTotal)).toEqual([167.4, 87.6]);
    const lines = new Set(final.entries.map((entry) => entry.line));
    expect(problems.filter((problem) => lines.has(problem.line))).toEqual([]);
  });

  test.each([
    ["Hommes B - Groupe Tier II 1 M", "M", "B - Groupe Tier II", "1m", null],
    ["Femmes B - Groupe Tier I Plate-forme", "F", "B - Groupe Tier I", "platform", null],
    ["Hommes Open 3 M Semis", "M", "Open", "3m", "semi"],
    ["Femmes Open 3 M Semi-A", "F", "Open", "3m", "semi"],
    ["Femmes Open 3 M Semi-B", "F", "Open", "3m", "semi"],
    ["Femmes Senior Espoir Plate-forme", "F", "Senior Espoir", "platform", null],
    ["Womens-Femmes Mixed 10 M Synchro", "F", "Mixed", "synchro_10m", null],
  ])("reads the title %s with no unrecognized event title", async (title, sex, ageGroup, apparatus, round) => {
    const text = (await fixtureText("iss-booklet-archive.txt")).replace(
      "Hommes B - Groupe Tier II 1 M",
      title,
    );
    const { events, problems } = parseIssBooklet(text);
    expect(eventTitled(events, title)).toMatchObject({ sex, ageGroup, apparatus, round });
    expect(problems.filter((problem) => problem.reason === "unrecognized event title")).toEqual([]);
  });
});

describe("parseIssBooklet on ISS shapes fixed in 1.7.0", () => {
  // Pages 4 to 6 print the meet line and venue: read alone, they need no venue swap.
  const fromPage = (text: string, page: number) =>
    text
      .split("\f")
      .slice(page - 1)
      .join("\f");

  test("takes the meet from the first page that prints it under the venue the first page printed alone", async () => {
    const text = await fixtureText("iss-booklet-shapes.txt");
    const { meet, events, problems } = parseIssBooklet(text);
    expect(meet).toMatchObject({ name: "Championnat Régionale Zibou", venue: "Valmonde" });
    const prelim = eventTitled(events, "Femmes A - Groupe 3 M Prélims");
    expect(prelim.entries.map((entry) => [entry.divers, entry.total, entry.dives.length])).toEqual([
      [["QUIRBEL, NAOMI"], 224.1, 6],
    ]);
    // The venue-only page after it is the booklet's meet too.
    expect(problems.filter((problem) => problem.reason === "page of another meet")).toEqual([]);
  });

  test("reads a DD glued to the code (`1.6401C`) as the DD and the code", async () => {
    const text = fromPage(await fixtureText("iss-booklet-shapes.txt"), 4);
    const { events, problems } = parseIssBooklet(text);
    const espoir = eventTitled(events, "Femmes D - Groupe Espoir 3 M Prélims");
    const glued = espoir.entries.find((entry) => entry.rank === 17);
    expect(glued?.dives.map((dive) => dive.code)).toEqual(["101C", "201C", "301C", "401C", "103C"]);
    expect(glued?.dives[3]).toMatchObject({
      line: lineOf(text, "1.6401C"),
      dd: 1.6,
      scores: [5, 4.5, 4.5, 5, 5],
      points: 23.2,
      check: "ok",
    });
    expect(glued?.dives.at(-1)?.runningTotal).toBe(106.4);
    const lines = new Set([
      lineOf(text, "17. BOUVRANT"),
      lineOf(text, "1.6401C"),
      lineOf(text, "1.6103C"),
    ]);
    expect(problems.filter((problem) => lines.has(problem.line))).toEqual([]);
  });

  test("reads the group `MB` as printed and a number in the club column as no club", async () => {
    const text = fromPage(await fixtureText("iss-booklet-shapes.txt"), 4);
    const { events, problems } = parseIssBooklet(text);
    const final = eventTitled(events, "Hommes B - Group 1 M Finals");
    expect(
      final.entries.map((entry) => [entry.rank, entry.group, entry.club, entry.dives.length]),
    ).toEqual([
      [3, "B", "XAVRIL", 7],
      [4, "MB", "", 7],
    ]);
    expect(final.entries[1].dives.at(-1)?.runningTotal).toBe(153.65);
    expect(problems.filter((problem) => problem.reason === "dive line without an entry")).toEqual(
      [],
    );
    expect(problems.filter((problem) => problem.line === lineOf(text, "VEXO, MATHIS"))).toEqual([]);
  });

  test("reads the group `FA` with the club number `10` the same way", async () => {
    const text = fromPage(await fixtureText("iss-booklet-shapes.txt"), 4);
    const { events, problems } = parseIssBooklet(text);
    const final = eventTitled(events, "Femmes B - Group 3 M Finals");
    expect(
      final.entries.map((entry) => [entry.divers, entry.group, entry.club, entry.total]),
    ).toEqual([[["DUVOLT, ANNE"], "FA", "", 206.65]]);
    expect(final.entries[0].dives.at(-1)?.runningTotal).toBe(206.65);
    expect(problems).toEqual([]);
  });
});

describe("parseIssBooklet on venue lines that are not a venue (1.8.0)", () => {
  const withVenueLine = async (line: string) => {
    const text = await fixtureText("iss-booklet-meet.txt");
    return {
      original: parseIssBooklet(text),
      changed: parseIssBooklet(text.replaceAll("Piscine Exemple", line)),
    };
  };

  test("leaves the venue empty when every page repeats the meet name on the venue line", async () => {
    const { original, changed } = await withVenueLine("Rencontre  Exemple 2026");
    expect(changed.meet).toEqual({ ...original.meet, venue: "" });
    expect(changed.events).toEqual(original.events);
    expect(changed.problems).toEqual(original.problems);
  });

  test.each([
    ["Competition, Location"],
    ["COMPETITION,LOCATION"],
    ["Compétition, Lieu"],
  ])("leaves the venue empty when the venue line is the ISS template text %s", async (line) => {
    const { original, changed } = await withVenueLine(line);
    expect(changed.meet).toEqual({ ...original.meet, venue: "" });
    expect(changed.problems).toEqual(original.problems);
  });

  test.each([
    ["13-14 avril 2013"],
    ["30 décembre et 1er décembre"],
    ["July 5-7, 2019"],
  ])("leaves the venue empty when the venue line holds only the date %s", async (line) => {
    const { original, changed } = await withVenueLine(line);
    expect(changed.meet).toEqual({ ...original.meet, venue: "" });
    expect(changed.problems).toEqual(original.problems);
  });

  test.each([
    ["Rencontre Exemple 2026, Piscine Exemple"],
    ["Piscine Exemple 2026"],
  ])("keeps a real venue that contains the meet name's words: %s", async (line) => {
    const { changed } = await withVenueLine(line);
    expect(changed.meet.venue).toBe(line);
  });
});

describe("parseIssBooklet on events printed only as standings (1.9.0)", () => {
  test("an event printed only as standings keeps each row's rank, diver, club and total, with no dives and no problem", async () => {
    const text = await fixtureText("iss-booklet-standings-only.txt");
    const { events, problems } = parseIssBooklet(text);
    const standings = eventTitled(events, "Garçons B - Groupe 3 M Finales");
    expect(standings.entries.map((entry) => entry.rank)).toEqual([1, 2, 3]);
    expect(standings.entries.map((entry) => entry.divers)).toEqual([
      ["MODÈLE, Denis"],
      ["GABARIT, Émile"],
      ["CALQUE, Félix"],
    ]);
    expect(standings.entries.map((entry) => entry.club)).toEqual(["CLUBX", "CLUBY", ""]);
    expect(standings.entries.map((entry) => entry.total)).toEqual([210.4, 205, 198.15]);
    expect(standings.entries.every((entry) => entry.dives.length === 0)).toBe(true);
    expect(standings.entries.every((entry) => entry.carriedTotal === 0)).toBe(true);
    const from = lineOf(text, "Garçons B - Groupe 3 M Finales");
    const to = lineOf(text, "Filles B - Groupe 3 M Finales");
    expect(problems.filter((problem) => problem.line >= from && problem.line < to)).toEqual([]);
  });

  test("an event printed dive by dive and as standings keeps only its dive-by-dive entries", async () => {
    const { events } = await fixture("iss-booklet-standings-only.txt");
    const both = eventTitled(events, "Filles A - Groupe 1 M Finales");
    expect(both.entries).toHaveLength(2);
    expect(both.entries.map((entry) => entry.dives.length)).toEqual([3, 3]);
  });

  test("an event with a line left unread under its entry is not read as standings", async () => {
    const text = await fixtureText("iss-booklet-standings-only.txt");
    const { events, problems } = parseIssBooklet(text);
    expect(events.map((event) => event.title)).not.toContain("Filles B - Groupe 3 M Finales");
    expect(problems).toEqual([
      {
        line: lineOf(text, "Filles B - Groupe 3 M Finales"),
        reason: "event printed, not imported: Filles B - Groupe 3 M Finales",
      },
      { line: lineOf(text, "???? 12"), reason: "unrecognized line" },
    ]);
  });
});

describe("parseIssBooklet on standings edge cases (1.9.1)", () => {
  test("a team event printed only as standings is not read, as in 1.8.0, and is reported as printed, not imported", async () => {
    const text = await fixtureText("iss-booklet-standings-edge.txt");
    const { events, problems } = parseIssBooklet(text);
    expect(events.map((event) => event.title)).toEqual(["Filles B - Groupe 1 M Finales"]);
    const from = lineOf(text, "Mixed Team Event");
    const to = lineOf(text, "Filles B - Groupe 1 M Finales");
    expect(problems.filter((problem) => problem.line >= from && problem.line < to)).toEqual([
      { line: from, reason: "event printed, not imported: Mixed Team Event" },
    ]);
  });
});

describe("parseIssBooklet on events printed but not imported (1.10.0)", () => {
  const notImported = (problems: { line: number; reason: string }[]) =>
    problems.filter((problem) => problem.reason.startsWith("event printed, not imported"));
  const UNREADABLE = "SURPRISE LINE THE PARSER CANNOT READ";

  /** The print-dates fixture with the entry line of its `Filles A - Groupe 3 M Finales` page unreadable. */
  async function unreadableText(): Promise<string> {
    const lines = (await fixtureText("iss-booklet-print-dates.txt")).split("\n");
    expect(lines[43]).toContain("FICTIF, Béatrice");
    lines[43] = UNREADABLE;
    return lines.join("\n");
  }

  test("a title whose entry lines cannot be read is reported once, on its title line", async () => {
    const text = await unreadableText();
    const { problems } = parseIssBooklet(text);
    expect(notImported(problems)).toEqual([
      {
        line: lineOf(text, "Filles A - Groupe 3 M Finales"),
        reason: "event printed, not imported: Filles A - Groupe 3 M Finales",
      },
    ]);
  });

  test("a title printed on two pages is reported once, on the first page's title line", async () => {
    const base = await unreadableText();
    const lines = base.split("\n");
    const from = lines.findIndex((line) => line.includes("Filles A - Groupe 3 M Finales"));
    const to = lines.findIndex((line, at) => at > from && line.includes("Licensed to"));
    const text = `${base}\f${lines.slice(from, to + 1).join("\n")}`;
    const { problems } = parseIssBooklet(text);
    expect(notImported(problems)).toEqual([
      {
        line: from + 1,
        reason: "event printed, not imported: Filles A - Groupe 3 M Finales",
      },
    ]);
  });

  test("a title on a page of another meet is not reported", async () => {
    const other = [
      "                                   Garçons A - Groupe 1 M Finales",
      "                                          Autre Rencontre 2025",
      "                                            Piscine Ailleurs",
      "",
      " Ex. Range Nom                                    Groupe           Club                                Total",
      "",
      UNREADABLE,
      "Créé avec le ISS Meet Management Suite integratedsports.net                  Imprimé: 15/03/2026 6:54:36 PM",
      "                                            Licensed to Plongeon Québec                            Page: 9",
    ].join("\n");
    const text = `${await fixtureText("iss-booklet-print-dates.txt")}\f${other}`;
    const { problems } = parseIssBooklet(text);
    expect(problems).toContainEqual({
      line: lineOf(text, "Autre Rencontre 2025"),
      reason: "page of another meet",
    });
    expect(notImported(problems)).toEqual([]);
  });

  test("a `Combiné` dropped for its girls' and boys' events is not reported", async () => {
    const { problems } = await fixture("iss-booklet-combine.txt");
    expect(notImported(problems)).toEqual([]);
  });

  test("a title with no sex keeps its problem and adds this one", async () => {
    const text = await fixtureText("iss-booklet-english.txt");
    const { problems } = parseIssBooklet(text);
    expect(
      problems.filter((p) => p.line === lineOf(text, "Open Other Tier II")).map((p) => p.reason),
    ).toEqual([
      "event title names no sex",
      "event printed, not imported: Open Other Tier II 1 M Prelims",
    ]);
  });
});

describe("parseIssBooklet on a high-dive final printed under its prelim's title (1.12.0)", () => {
  const WOMEN = "Womens-Femmes B - Group High Diving";
  const FILE = "iss-booklet-high-dive-rounds.txt";
  const shape = (events: BookletEvent[]) =>
    events.map((event) => [
      event.title,
      event.sex,
      event.ageGroup,
      event.apparatus,
      event.round,
      event.entries.length,
    ]);
  const carried = (event: BookletEvent) =>
    event.entries.map((entry) => [
      entry.carriedTotal,
      entry.total,
      entry.dives.map((dive) => dive.runningTotal),
    ]);
  const pages = async () => (await fixtureText(FILE)).split("\f");
  const UNCARRIED = [
    "entry total: expected 81.60, printed 259.35",
    "entry total: expected 65.10, printed 216.30",
    "entry total: expected 54.00, printed 203.40",
  ];

  test("reads the repeated title's page as the final, carrying the prelim totals", async () => {
    const { events, problems } = await fixture(FILE);
    expect(problems).toEqual([]);
    expect(shape(events)).toEqual([
      [WOMEN, "F", "B", "high_diving", null, 3],
      [WOMEN, "F", "B", "high_diving", "final", 3],
      ["Mens-Hommes A1 - Group Platform Finals", "M", "A1", "high_diving", "final", 2],
      ["Mens-Hommes A - Group Platform Finals", "M", "A", "platform", "final", 1],
    ]);
    expect(events.map((event) => event.judges)).toEqual([5, 5, 5, 5]);
    expect(events[0].entries.map((entry) => entry.total)).toEqual([177.75, 151.2, 149.4]);
    expect(carried(events[1])).toEqual([
      [177.75, 259.35, [259.35]],
      [151.2, 216.3, [216.3]],
      [149.4, 203.4, [203.4]],
    ]);
    for (const event of events) {
      const divers = event.entries.map((entry) => entry.divers.join("|"));
      expect(new Set(divers).size).toBe(divers.length);
    }
  });

  test("reads platform events with a dive above 10 m as high diving, mixed heights included", async () => {
    const { events } = await fixture(FILE);
    const high = eventTitled(events, "Mens-Hommes A1 - Group Platform Finals");
    expect([high.apparatus, high.round]).toEqual(["high_diving", "final"]);
    expect(high.entries.map((entry) => entry.dives.map((dive) => dive.height))).toEqual([
      ["15M", "15M"],
      ["10M", "15M"],
    ]);
    expect(eventTitled(events, "Mens-Hommes A - Group Platform Finals").apparatus).toBe("platform");
  });

  test("keeps one event when the repeated page's totals equal its dives", async () => {
    const p = await pages();
    p[3] = p[3].replace("259.35", "81.60").replace("216.30", "65.10").replace("203.40", "54.00");
    const { events, problems } = parseIssBooklet(p.join("\f"));
    expect(problems).toEqual([]);
    expect(shape(events)).toHaveLength(3);
    expect(shape(events)[0]).toEqual([WOMEN, "F", "B", "high_diving", null, 6]);
  });

  test("keeps one event when the repeated page names other divers", async () => {
    const p = await pages();
    p[3] = p[3]
      .replace("1.   EXEMPLE, Alice", "4.   MAQUETTE, Gaëlle")
      .replace("2.   FICTIF, Béatrice", "5.   BROUILLON, Hélène")
      .replace("3.   ESSAI, Chloé", "6.   ESQUISSE, Inès");
    const { events, problems } = parseIssBooklet(p.join("\f"));
    expect(shape(events)).toHaveLength(3);
    expect(shape(events)[0]).toEqual([WOMEN, "F", "B", "high_diving", null, 6]);
    expect(problems.map((problem) => problem.reason)).toEqual(UNCARRIED);
  });

  test("reads a final printed with running totals the same as a points-only one", async () => {
    const main = await fixture(FILE);
    const p = await pages();
    p[3] = p[3]
      .replace("81.60\n", "81.60     259.35 (1)\n")
      .replace("65.10\n", "65.10     216.30 (2)\n")
      .replace("54.00\n", "54.00     203.40 (3)\n");
    const { events, problems } = parseIssBooklet(p.join("\f"));
    expect(problems).toEqual([]);
    expect(shape(events)).toEqual(shape(main.events));
    expect(carried(events[1])).toEqual(carried(main.events[1]));
    expect(events[1].entries.map((entry) => entry.dives[0].rankAfter)).toEqual([1, 2, 3]);
  });

  test("reads a zero copy before the real page of a roundless title as one entry", async () => {
    const text = (await fixtureText("iss-booklet-zero-copy.txt")).replaceAll(
      "Hommes B - Groupe 3 M Finales",
      "Hommes B - Groupe Espoir 3 M",
    );
    const { events, problems } = parseIssBooklet(text);
    expect(problems).toEqual([]);
    expect(
      events.map((event) => [
        event.ageGroup,
        event.apparatus,
        event.round,
        event.entries.map((entry) => entry.total),
      ]),
    ).toEqual([["B - Groupe Espoir", "3m", null, [52.2]]]);
  });

  test("reads an exact reprint of a roundless title's page once, in one event", async () => {
    const p = await pages();
    const { events, problems } = parseIssBooklet([p[0], p[3], p[3]].join("\f"));
    expect(shape(events)).toEqual([[WOMEN, "F", "B", "high_diving", null, 3]]);
    expect(problems.map((problem) => problem.reason)).toEqual(UNCARRIED);
  });
});

describe("parseIssBooklet bounds: line cap, name and club caps, linear scale", () => {
  const HEAD = [
    "Filles A - Groupe 1 M Finales",
    "Rencontre Test 2026",
    "Piscine Test",
    " Ex. Range Nom                                    Groupe           Club                                Total",
    "",
  ];

  function entryLines(rank: number, name: string): string[] {
    const lines = [
      `     ${rank}.   ${name.padEnd(36)}A - Groupe       CLUBX                              112.50`,
    ];
    for (let dive = 1; dive <= 5; dive++) {
      const running = (22.5 * dive).toFixed(2);
      lines.push(
        `                   401B    1.5           5.0 5.0 5.0                               22.50      ${running} (${rank})`,
      );
    }
    return lines;
  }

  const base = [...HEAD, ...entryLines(1, "ALPHAX, Anna"), ...entryLines(2, "BETAX, Bea")];
  const longLines = [
    "x".repeat(200_000),
    "x".repeat(200_000),
    "x".repeat(200_000),
    "x".repeat(1000),
  ];

  test("the base text is one event with two entries and no problems", () => {
    expect(base).toHaveLength(17);
    const { events, problems } = parseIssBooklet(base.join("\n"));
    expect(events).toHaveLength(1);
    expect(events[0].entries.map((entry) => entry.divers)).toEqual([
      ["ALPHAX, Anna"],
      ["BETAX, Bea"],
    ]);
    expect(events[0].entries.map((entry) => entry.total)).toEqual([112.5, 112.5]);
    expect(problems).toEqual([]);
    console.log(
      `CHECK A1 base events=${events.length} entries=${events[0].entries.length} problems=${problems.length}`,
    );
  });

  test("skips plain lines over 512 characters with one problem each, in time", () => {
    const text = [...base, ...longLines].join("\n");
    const started = performance.now();
    const { events, problems } = parseIssBooklet(text);
    const ms = performance.now() - started;
    expect(events).toHaveLength(1);
    expect(events[0].entries).toHaveLength(2);
    expect(problems).toEqual([
      { line: 18, reason: "line too long: 200000 characters" },
      { line: 19, reason: "line too long: 200000 characters" },
      { line: 20, reason: "line too long: 200000 characters" },
      { line: 21, reason: "line too long: 1000 characters" },
    ]);
    expect(ms).toBeLessThan(1000);
    console.log(
      `CHECK A1 events=${events.length} entries=${events[0].entries.length} problems=${problems.length} kinds=line too long lines=${problems.map((problem) => problem.line).join(",")} ms=${ms.toFixed(1)}`,
    );
  });

  test("parses a line of exactly 512 characters and skips one of 513", () => {
    const row = (length: number): string => `${base[5]}${" ".repeat(0)}`.padEnd(length, "y");
    const at = parseIssBooklet([...base, row(512)].join("\n"));
    expect(at.problems.map((problem) => problem.reason)).toEqual(["unrecognized line"]);
    const over = parseIssBooklet([...base, row(513)].join("\n"));
    expect(over.problems).toEqual([{ line: 18, reason: "line too long: 513 characters" }]);
    console.log(
      `CHECK A1 limit at512=${at.problems.map((problem) => problem.reason).join("|")} at513=${over.problems.map((problem) => problem.reason).join("|")}`,
    );
  });

  test("a skipped line inside an entry leaves the entry's other dives in place", () => {
    const text = [...base.slice(0, 7), "z".repeat(5000), ...base.slice(7)].join("\n");
    const { events, problems } = parseIssBooklet(text);
    expect(events[0].entries[0].dives).toHaveLength(5);
    expect(events[0].entries[1].dives).toHaveLength(5);
    expect(problems).toEqual([{ line: 8, reason: "line too long: 5000 characters" }]);
    expect(problems.some((problem) => problem.reason === "dive line without an entry")).toBe(false);
    console.log(
      `CHECK A1 continued dives=${events[0].entries[0].dives.length} problems=${problems.map((problem) => `${problem.line}:${problem.reason}`).join(",")}`,
    );
  });

  test("a skipped line keeps its form feeds, so the page break stays", () => {
    const second = [...HEAD, ...entryLines(1, "GAMMAX, Gia")].map((line) =>
      line.replace("Filles A -", "Filles B -"),
    );
    const text = [...base, `\f${"w".repeat(4000)}`, ...second].join("\n");
    const { events, problems } = parseIssBooklet(text);
    expect(events.map((event) => event.title)).toEqual([
      "Filles A - Groupe 1 M Finales",
      "Filles B - Groupe 1 M Finales",
    ]);
    expect(problems).toEqual([{ line: 18, reason: "line too long: 4000 characters" }]);
    console.log(
      `CHECK A1 page break events=${events.length} problems=${problems.map((problem) => `${problem.line}:${problem.reason}`).join(",")}`,
    );
  });

  test("a skipped ranked heading ends the entry before it, so its dives are not reassigned", () => {
    const heading = entryLines(2, "BETAX, Bea")[0];
    const long = heading.replace("CLUBX", "C".repeat(5 + 513 - heading.length));
    expect(long).toHaveLength(513);
    const text = [
      ...base.slice(0, 11),
      long,
      ...entryLines(2, "BETAX, Bea").slice(1),
      ...entryLines(3, "GAMMAX, Gia"),
    ].join("\n");
    const { events, problems } = parseIssBooklet(text);
    expect(events).toHaveLength(1);
    expect(events[0].entries.map((entry) => entry.rank)).toEqual([1, 3]);
    expect(events[0].entries.map((entry) => entry.dives.length)).toEqual([5, 5]);
    expect(events[0].entries.map((entry) => entry.total)).toEqual([112.5, 112.5]);
    expect(problems).toEqual([
      { line: 12, reason: "line too long: 513 characters" },
      ...[13, 14, 15, 16, 17].map((line) => ({ line, reason: "dive line without an entry" })),
    ]);
    console.log(
      `CHECK A1 individual-entry-boundary ranks=${events[0].entries.map((entry) => entry.rank)} dives=${events[0].entries.map((entry) => entry.dives.length)} totals=${events[0].entries.map((entry) => entry.total.toFixed(2))}`,
    );
    console.log(
      `CHECK A1 individual-entry-boundary problems=${problems.map((problem) => `${problem.line}:${problem.reason}`).join(",")}`,
    );
  });

  test("a skipped ranked heading with long indentation still ends the entry before it", () => {
    const heading = entryLines(2, "BETAX, Bea")[0];
    const long = `${" ".repeat(600)}${heading}`;
    expect(long.length).toBeGreaterThan(512);
    const text = [
      ...base.slice(0, 11),
      long,
      ...entryLines(2, "BETAX, Bea").slice(1),
      ...entryLines(3, "GAMMAX, Gia"),
    ].join("\n");
    const { events, problems } = parseIssBooklet(text);
    expect(events).toHaveLength(1);
    expect(events[0].entries.map((entry) => entry.rank)).toEqual([1, 3]);
    expect(events[0].entries.map((entry) => entry.dives.length)).toEqual([5, 5]);
    expect(events[0].entries.map((entry) => entry.total)).toEqual([112.5, 112.5]);
    expect(problems).toEqual([
      { line: 12, reason: `line too long: ${600 + heading.length} characters` },
      ...[13, 14, 15, 16, 17].map((line) => ({ line, reason: "dive line without an entry" })),
    ]);
    console.log(
      `CHECK A1 indented-entry-boundary ranks=${events[0].entries.map((entry) => entry.rank)} dives=${events[0].entries.map((entry) => entry.dives.length)} totals=${events[0].entries.map((entry) => entry.total.toFixed(2))}`,
    );
    console.log(
      `CHECK A1 indented-entry-boundary problems=${problems.map((problem) => `${problem.line}:${problem.reason}`).join(",")}`,
    );
  });

  test("on a team page a skipped ranked heading ends the entry and its dive", () => {
    const long = `[V] 2. ${"C".repeat(500)} 30.00`;
    expect(long).toHaveLength(513);
    const text = [
      "Mixed Team Event",
      "MeetX",
      "PiscineX",
      "Ex. Rank Total",
      "Ex. # Total",
      "1. CLUBX 30.00",
      "ALPHAX, Anna 3M 401B 2.0 5.0 5.0 5.0 30.00",
      long,
      "BETAX, Bea",
      "BETAX, Bea 3M 401B 2.0 5.0 5.0 5.0 30.00",
      "3. CLUBZ 30.00",
      "GAMMAX, Gia 3M 401B 2.0 5.0 5.0 5.0 30.00",
    ].join("\n");
    const { events, problems } = parseIssBooklet(text);
    expect(events).toHaveLength(1);
    const entries = events[0].entries;
    expect(entries.map((entry) => entry.rank)).toEqual([1, 3]);
    expect(entries.map((entry) => entry.divers)).toEqual([["ALPHAX, Anna"], ["GAMMAX, Gia"]]);
    expect(entries.map((entry) => entry.dives.map((dive) => dive.diverIndexes))).toEqual([
      [[0]],
      [[0]],
    ]);
    expect(entries.map((entry) => entry.dives.map((dive) => dive.runningTotal))).toEqual([
      [30],
      [30],
    ]);
    expect(problems).toEqual([
      { line: 8, reason: "line too long: 513 characters" },
      { line: 9, reason: "unrecognized line" },
      { line: 10, reason: "dive line without an entry" },
    ]);
    console.log(
      `CHECK A1 team-entry-boundary ranks=${entries.map((entry) => entry.rank)} dives=${entries.map((entry) => entry.dives.length)} members=${entries.map((entry) => entry.divers.length)} totals=${entries.map((entry) => entry.dives.at(-1)?.runningTotal.toFixed(2))}`,
    );
    console.log(
      `CHECK A1 team-entry-boundary problems=${problems.map((problem) => `${problem.line}:${problem.reason}`).join(",")}`,
    );
  });

  const NAME_LIMIT = 120;
  const CLUB_LIMIT = 64;
  // Standings only: an unreadable first row adds no entry, the second row is read.
  const ROW_FORMATS = {
    ENTRY: (name: string, club: string) => `1.   ${name}   A - Groupe   ${club}   100.00`,
    ENTRY_LETTER_GROUP: (name: string, club: string) => `1.   ${name}   A   ${club}   100.00`,
  } as const;

  for (const [format, row] of Object.entries(ROW_FORMATS)) {
    const parseRow = (name: string, club: string) =>
      parseIssBooklet(
        [...HEAD, row(name, club), "2.   OTHERX   A - Groupe   CLUBX   90.00"].join("\n"),
      );

    for (const [what, limit, make] of [
      ["name", NAME_LIMIT, (n: number): [string, string] => ["N".repeat(n), "CLUBX"]],
      ["club", CLUB_LIMIT, (n: number): [string, string] => ["NAMEX", "C".repeat(n)]],
    ] as const) {
      test(`${format}: a ${what} of ${limit} characters reads, one of ${limit + 1} does not`, () => {
        const at = parseRow(...make(limit));
        const [name, club] = make(limit);
        expect(at.problems).toEqual([]);
        expect(
          at.events[0].entries.map((entry) => [
            entry.rank,
            entry.divers[0],
            entry.club,
            entry.total,
          ]),
        ).toEqual([
          [1, name, club, 100],
          [2, "OTHERX", "CLUBX", 90],
        ]);
        const over = parseRow(...make(limit + 1));
        expect(over.problems).toEqual([{ line: 6, reason: "unrecognized line" }]);
        expect(over.events[0].entries.map((entry) => entry.rank)).toEqual([2]);
        console.log(
          `CHECK A1 ${format} ${what} at=${limit} read=${at.events[0].entries.length} over=${limit + 1} problems=${over.problems.map((problem) => problem.reason).join("|")} entries=${over.events[0].entries.length}`,
        );
      });
    }
  }

  /** A made-up diver name from letters only: 1 -> `AAAB, Bea`. */
  function diver(index: number): string {
    let rest = index;
    let letters = "";
    do {
      letters = String.fromCharCode(65 + (rest % 26)) + letters;
      rest = Math.floor(rest / 26);
    } while (rest > 0);
    return `${letters.padStart(5, "A")}, Bea`;
  }

  const PAGE_HEAD = (title: string): string => `${title}\nMeetX\nPiscineX\nEx. Range Nom\n`;
  const DIVE = "101C 1.2 5.0 5.0 5.0 18.00";
  // A loaded CI runner took 2,890 ms for 40,000 events on 2026-11-23 (#109).
  // These tests guard against tenfold slowdowns, not small changes.
  const SCALE_LIMIT_MS = 5000;

  test("scale: a team of 20,000 members parses in under five seconds", () => {
    const lines = [
      "Mixed Team Event",
      "MeetX",
      "PiscineX",
      "Ex. Rank Total",
      "Ex. # Total",
      "1. CLUBX 9999.99",
    ];
    for (let member = 0; member < 20_000; member++)
      lines.push(`${diver(member)} 3M 401B 2.0 5.0 30.00`);
    const text = lines.join("\n");
    const started = performance.now();
    const { events } = parseIssBooklet(text);
    const ms = performance.now() - started;
    expect(events).toHaveLength(1);
    expect(events[0].entries).toHaveLength(1);
    expect(events[0].entries[0].divers).toHaveLength(20_000);
    expect(ms).toBeLessThan(SCALE_LIMIT_MS);
    console.log(`CHECK A1 scale team members=20000 entries=1 ms=${ms.toFixed(1)}`);
  });

  const SCALE_HEADERS = ["Mixed Team Event", "MeetX", "PiscineX", "Ex. Rank Total", "Ex. # Total"];
  const distinct = (values: string[]): string => [...new Set(values)].join("|");

  test("scale: 4,096 padded 512-character team dive lines parse under five seconds", () => {
    const parts = ["ZORBLE, Niva", "3M 401B 2.0 5.010.0", "6.0", "36.00 -1"];
    const extra = 512 - parts.join("").length;
    const row = parts
      .map((part, at) =>
        at === 0 ? part : `${" ".repeat(Math.floor((extra + at - 1) / 3))}${part}`,
      )
      .join("");
    const lines = [...SCALE_HEADERS];
    for (let i = 1; i <= 32; i++) {
      lines.push(`${i}. CLUBX-${i} 4608.00`);
      for (let copy = 0; copy < 128; copy++) lines.push(row);
    }
    const text = lines.join("\n");
    const bytes = new TextEncoder().encode(text).length;
    expect(row.length).toBe(512);
    expect(bytes).toBe(2_101_960);
    const started = performance.now();
    const { events, problems } = parseIssBooklet(text);
    const ms = performance.now() - started;
    expect(ms).toBeLessThan(SCALE_LIMIT_MS);
    expect(events).toHaveLength(1);
    expect(events[0].entries).toHaveLength(32);
    expect(problems).toEqual([]);
    const dives = events[0].entries.flatMap((entry) => entry.dives);
    for (const entry of events[0].entries) {
      expect(entry.dives).toHaveLength(128);
      expect(entry.divers).toHaveLength(1);
      expect(entry.total).toBe(4608);
      expect(entry.dives[127].runningTotal).toBe(4608);
    }
    for (const dive of dives) {
      expect(dive.scores).toEqual([5, 10, 6]);
      expect(dive.penalty).toBe(1);
      expect(dive.points).toBe(36);
    }
    const totals = events[0].entries.flatMap((entry) => [
      entry.total,
      entry.dives[127].runningTotal,
    ]);
    console.log(
      `CHECK A3 team-padded width=${row.length} bytes=${bytes} events=${events.length} entries=${events[0].entries.length} dives=${dives.length} problems=${problems.length} scores=${distinct(dives.map((dive) => dive.scores.join(",")))} penalties=${distinct(dives.map((dive) => String(dive.penalty)))} points=${distinct(dives.map((dive) => dive.points.toFixed(2)))} members=${distinct(events[0].entries.map((entry) => String(entry.divers.length)))} totals=${distinct(totals.map((total) => total.toFixed(2)))} ms=${ms.toFixed(2)}`,
    );
  });

  test("scale: 4,096 compact team rows missing points are reported without slowing the parse", () => {
    const valid = "ZORBLE, Niva 3M 401B 2.0 5.010.0 6.0 36.00 -1";
    const malformed = "ZORBLE, Niva 3M 401B 2.0 5.010.0 6.0";
    const lines = [...SCALE_HEADERS];
    const malformedLines: number[] = [];
    for (let i = 1; i <= 32; i++) {
      lines.push(`${i}. CLUBX-${i} 36.00`);
      lines.push(valid);
      for (let copy = 0; copy < 128; copy++) {
        lines.push(malformed);
        malformedLines.push(lines.length);
      }
    }
    const text = lines.join("\n");
    const bytes = new TextEncoder().encode(text).length;
    expect(malformed.length).toBe(36);
    expect(bytes).toBe(153_672);
    const started = performance.now();
    const { events, problems } = parseIssBooklet(text);
    const ms = performance.now() - started;
    expect(ms).toBeLessThan(SCALE_LIMIT_MS);
    expect(events).toHaveLength(1);
    expect(events[0].entries).toHaveLength(32);
    for (const entry of events[0].entries) {
      expect(entry.dives).toHaveLength(1);
      expect(entry.dives[0].runningTotal).toBe(36);
      expect(entry.total).toBe(36);
    }
    expect(problems).toHaveLength(4096);
    expect(problems).toEqual(malformedLines.map((line) => ({ line, reason: "unrecognized line" })));
    const dives = events[0].entries.flatMap((entry) => entry.dives);
    console.log(
      `CHECK A3 team-malformed width=${malformed.length} bytes=${bytes} events=${events.length} entries=${events[0].entries.length} dives=${dives.length} problems=${problems.length} kinds=${distinct(problems.map((problem) => problem.reason))} ms=${ms.toFixed(2)}`,
    );
  });

  test("scale: a prelim and a final of 12,000 entries each carry the prelim's points", () => {
    const pageOf = (title: string, from: number, to: number): string => {
      const rows: string[] = [];
      for (let at = from; at < to; at++) rows.push(`1. ${diver(at)} A - Group CX 18.00\n${DIVE}`);
      return `\f${PAGE_HEAD(title)}${rows.join("\n")}\n`;
    };
    const final = (from: number, to: number): string => {
      const rows: string[] = [];
      for (let at = from; at < to; at++) rows.push(`1. ${diver(at)} A - Group CX 36.00\n${DIVE}`);
      return `\f${PAGE_HEAD("Filles A - Groupe 1 M Finals")}${rows.join("\n")}\n`;
    };
    const parts: string[] = [];
    for (let from = 0; from < 12_000; from += 1000) {
      parts.push(pageOf("Filles A - Groupe 1 M Prelims", from, from + 1000));
    }
    for (let from = 0; from < 12_000; from += 1000) parts.push(final(from, from + 1000));
    const text = parts.join("");
    const started = performance.now();
    const { events, problems } = parseIssBooklet(text);
    const ms = performance.now() - started;
    expect(events.map((event) => [event.round, event.entries.length])).toEqual([
      ["prelim", 12_000],
      ["final", 12_000],
    ]);
    const carried = events[1].entries.map((entry) => entry.carriedTotal);
    expect(carried.every((points) => points === 18)).toBe(true);
    expect(events[1].entries[11_999].dives[0].runningTotal).toBe(36);
    expect(problems).toEqual([]);
    expect(ms).toBeLessThan(SCALE_LIMIT_MS);
    console.log(
      `CHECK A1 scale carry prelim=${events[0].entries.length} final=${events[1].entries.length} carried=${carried[0]} ms=${ms.toFixed(1)}`,
    );
  });

  test("scale: one kind with 40,000 events carries each final from its prelim in under five seconds", () => {
    // Events are told apart by their printed title. The round word must end it, so the number
    // `at` is written as the width (1 to 8 spaces) of five gaps between words: every title reads as
    // the same sex, age group, apparatus and round.
    const title = (at: number, round: string): string => {
      const gap = (shift: number): string => " ".repeat(1 + (Math.floor(at / 8 ** shift) % 8));
      return `Filles${gap(0)}A${gap(1)}-${gap(2)}Groupe${gap(3)}1 M${gap(4)}${round}`;
    };
    const parts: string[] = [];
    for (let at = 0; at < 20_000; at++) {
      parts.push(
        `\f${PAGE_HEAD(title(at, "Prelims"))}1. ${diver(at)} A - Group CX 18.00\n${DIVE}\n`,
      );
    }
    for (let at = 0; at < 20_000; at++) {
      parts.push(
        `\f${PAGE_HEAD(title(at, "Finals"))}1. ${diver(at)} A - Group CX 36.00\n${DIVE}\n`,
      );
    }
    const text = parts.join("");
    const started = performance.now();
    const { events } = parseIssBooklet(text);
    const ms = performance.now() - started;
    const prelims = events.filter((event) => event.round === "prelim");
    const finals = events.filter((event) => event.round === "final");
    expect(events).toHaveLength(40_000);
    expect(prelims).toHaveLength(20_000);
    expect(finals).toHaveLength(20_000);
    const carried = finals.flatMap((event) => event.entries.map((entry) => entry.carriedTotal));
    expect(carried).toHaveLength(20_000);
    expect(carried.every((points) => points === 18)).toBe(true);
    expect(ms).toBeLessThan(SCALE_LIMIT_MS);
    console.log(
      `CHECK A1 scale one-kind events=${events.length} prelim=${prelims.length} final=${finals.length} carried=${carried[0]} ms=${ms.toFixed(1)}`,
    );
  });

  test("scale: many finals of one diver against one prelim entry with many dives", () => {
    const prelimDives = 30_000;
    const finals = 40_000;
    // The first prelim dive scores 18.00, the others 0.30 each: the printed total is their sum
    // and the first running sum (18.00) explains the carry of every final entry.
    const prelimRows = [
      `1. ${diver(0)} A - Group CX ${(18 + ((prelimDives - 1) * 30) / 100).toFixed(2)}`,
      DIVE,
    ];
    for (let at = 1; at < prelimDives; at++) prelimRows.push("101C 1.0 0.1 0.1 0.1 0.30");
    const finalRows: string[] = [];
    for (let rank = 1; rank <= finals; rank++) {
      finalRows.push(`${rank}. ${diver(0)} A - Group CX 36.00\n${DIVE}`);
    }
    const text = `\f${PAGE_HEAD("Filles A - Groupe 1 M Prelims")}${prelimRows.join("\n")}\n\f${PAGE_HEAD("Filles A - Groupe 1 M Finals")}${finalRows.join("\n")}\n`;
    const started = performance.now();
    const { events, problems } = parseIssBooklet(text);
    const ms = performance.now() - started;
    expect(events.map((event) => [event.round, event.entries.length])).toEqual([
      ["prelim", 1],
      ["final", finals],
    ]);
    const carried = events[1].entries.map((entry) => entry.carriedTotal);
    expect(carried.every((points) => points === 18)).toBe(true);
    expect(
      problems.some((problem) => problem.reason.startsWith("carried points not explained")),
    ).toBe(false);
    expect(ms).toBeLessThan(SCALE_LIMIT_MS);
    console.log(
      `CHECK A1 scale carry-sums prelim_dives=${prelimDives} finals=${finals} carried=${carried[0]} ms=${ms.toFixed(1)}`,
    );
  });

  test("carry: a running sum explains a carry within 0.01, and not one 0.02 away", () => {
    // Prelim dives 10.00, 12.50, 7.25: running sums 10.00, 22.50, 29.75 (printed total 29.75).
    const prelim = `1. ${diver(0)} A - Group CX 29.75\n101C 1.2 5.0 5.0 5.0 10.00\n101C 1.2 5.0 5.0 5.0 12.50\n101C 1.2 5.0 5.0 5.0 7.25\n`;
    const run = (carry: number) => {
      const text = `\f${PAGE_HEAD("Filles A - Groupe 1 M Prelims")}${prelim}\f${PAGE_HEAD("Filles A - Groupe 1 M Finals")}1. ${diver(0)} A - Group CX ${(18 + carry).toFixed(2)}\n${DIVE}\n`;
      const { events, problems } = parseIssBooklet(text);
      return {
        carried: events[1].entries[0].carriedTotal,
        unexplained: problems.some((problem) =>
          problem.reason.startsWith("carried points not explained"),
        ),
      };
    };
    const outcomes: string[] = [];
    for (const carry of [9.99, 10, 10.01, 22.49, 22.5, 22.51, 29.74, 29.76]) {
      const result = run(carry);
      expect(result.unexplained).toBe(false);
      expect(result.carried).toBe(carry);
      outcomes.push(`${carry}=explained`);
    }
    for (const carry of [9.98, 10.02, 22.48, 22.52, 5.5]) {
      expect(run(carry).unexplained).toBe(true);
      outcomes.push(`${carry}=not-explained`);
    }
    console.log(`CHECK A1 carry-edges ${outcomes.join(" ")}`);
  });

  test("scale: one roundless title over 6,000 pages with a new diver on each", () => {
    const parts: string[] = [];
    for (let page = 0; page < 6000; page++) {
      parts.push(
        `\f${PAGE_HEAD("Filles A - Groupe 1 M")}1. ${diver(page)} A - Group CX 18.00\n${DIVE}\n`,
      );
    }
    const text = parts.join("");
    const started = performance.now();
    const { events } = parseIssBooklet(text);
    const ms = performance.now() - started;
    expect(events).toHaveLength(1);
    expect(events[0].entries).toHaveLength(6000);
    expect(ms).toBeLessThan(SCALE_LIMIT_MS);
    console.log(
      `CHECK A1 scale roundless events=1 entries=${events[0].entries.length} ms=${ms.toFixed(1)}`,
    );
  });
});
