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
      { line: 18, reason: "unrecognized event title" },
    ]);
  });

  test("keeps the failing dives, marked failed", async () => {
    const { events } = await fixture("iss-booklet-problems.txt");
    expect(events.map((event) => event.title)).toEqual([
      "Hommes Senior 1 M Finales",
      "Relais Exemple Finales",
    ]);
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
  test("splits the pair into two divers and skips the sum check", async () => {
    const { events, problems } = await fixture("iss-booklet-synchro.txt");
    expect(problems).toEqual([]);
    expect(events[0].apparatus).toBe("synchro_3m");
    expect(events[0].entries[0].divers).toEqual(["ESQUISSE, Léa", "CROQUIS, Maude"]);
    expect(events[0].entries[0].dives.map((dive) => dive.check)).toEqual(["skipped", "skipped"]);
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
  ] as const)("%s", (title, sex, ageGroup, apparatus, round) => {
    expect(parseEventTitle(title)).toEqual({ sex, ageGroup, apparatus, round });
  });

  test("keeps a title it cannot place visible", () => {
    expect(parseEventTitle("Mens-Hommes Open 3 M Repechage")).toMatchObject({
      sex: "M",
      round: null,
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
    // The unknown body line, and an English header away from the header block, stay problems.
    expect(problems).toEqual([
      { line: surprise, reason: "unrecognized line" },
      { line: surprise + 1, reason: "unrecognized line" },
    ]);
  });

  test("leaves English-only pages unread", async () => {
    const { events } = await fixture("iss-booklet-bilingual.txt");
    const names = events.flatMap((event) => event.entries.flatMap((entry) => entry.divers));
    expect(names).not.toContain("ANGLAIS, Aaron");
    expect(events.map((event) => event.title)).not.toContain("Mens-Hommes B - Group 3 M Finals");
    expect(events.map((event) => event.title)).not.toContain("Mixed Team Event");
  });
});
