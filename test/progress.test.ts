// The progress chart and the places of a personal best (worker/app/progress.ts), over stored rows.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sha = (letter: string) => letter.repeat(64);
const CLUB = uuid(900);

const [ANA, BEA, CLEO, DINA, EVA, HIDDEN, MAX, PAT, QUIN] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(uuid);

interface Meet {
  slug: string;
  date: string;
  published?: number;
}
const AUTUMN: Meet = { slug: sha("a"), date: "2025-11-01" };
const WINTER: Meet = { slug: sha("b"), date: "2026-02-01" };
const DRAFT: Meet = { slug: sha("c"), date: "2026-03-01", published: 0 };

interface Event {
  meet: Meet;
  ordinal: number;
  apparatus?: string;
  sex?: "F" | "M";
  ageGroup?: string;
  round?: "prelim" | "final";
}
interface Entry {
  event: Event;
  ordinal: number;
  divers: string[];
  /** The group printed on the entry's line. */
  group?: string;
  /** One dive for each number of points. */
  points: number[];
  club?: string | null;
  rawClub?: string;
  status?: "ranked" | "exhibition";
  carried?: number;
}

const FINAL: Event = { meet: AUTUMN, ordinal: 1 };
const PRELIM: Event = { meet: WINTER, ordinal: 1, round: "prelim", ageGroup: "13-14 - Groupe" };
const WINTER_FINAL: Event = { meet: WINTER, ordinal: 2 };
const SYNCHRO: Event = { meet: WINTER, ordinal: 3, apparatus: "synchro_3m" };
const BOYS: Event = { meet: WINTER, ordinal: 4, sex: "M" };
const UNSEEN: Event = { meet: DRAFT, ordinal: 1 };
// Cleo's own prelim: a carry is read from an earlier round printed with the same age group.
const CLEO_PRELIM: Event = { meet: WINTER, ordinal: 5, round: "prelim" };
// The C1 prelim's divers go on to the C final.
const C1_PRELIM: Event = { meet: WINTER, ordinal: 6, round: "prelim", ageGroup: "C1" };
const C_FINAL: Event = { meet: WINTER, ordinal: 7, ageGroup: "C" };
const OPEN: Event = { meet: AUTUMN, ordinal: 8, ageGroup: "Open" };
const UNTITLED: Event = { meet: WINTER, ordinal: 8, ageGroup: "" };
// Every entry of an event has the same number of dives, so carried and shorter lists are events of
// their own.
const CARRY_FINAL: Event = { meet: WINTER, ordinal: 9 };
const C_DIRECT_FINAL: Event = { meet: WINTER, ordinal: 10, ageGroup: "C" };
const SHORT_PRELIM: Event = { ...PRELIM, ordinal: 11 };

const ENTRIES: Entry[] = [
  // Ana: 60 and 70 on two dives, 90 on three, so only the first two make a line.
  { event: FINAL, ordinal: 1, divers: [ANA], points: [30, 30] },
  { event: WINTER_FINAL, ordinal: 1, divers: [ANA], points: [35, 35] },
  { event: PRELIM, ordinal: 1, divers: [ANA], points: [30, 30, 30] },
  // Bea ties Ana's 70 in another club, from a "- Groupe" event of the same age group.
  {
    event: SHORT_PRELIM,
    ordinal: 1,
    divers: [BEA],
    points: [40, 30],
    club: null,
    rawClub: "PRINTED",
  },
  // Cleo is above, with two carried dives counted through her prelim.
  { event: CLEO_PRELIM, ordinal: 1, divers: [CLEO], points: [50] },
  { event: CARRY_FINAL, ordinal: 1, divers: [CLEO], points: [45], carried: 50 },
  // The same two carried dives, from a C1 prelim into the C final.
  { event: C1_PRELIM, ordinal: 1, divers: [CLEO], points: [50] },
  { event: C_FINAL, ordinal: 1, divers: [CLEO], points: [45], carried: 50 },
  { event: C_DIRECT_FINAL, ordinal: 1, divers: [ANA], points: [20, 20] },
  // One dive where the event's others have two: a slot printed with no dive code.
  { event: WINTER_FINAL, ordinal: 5, divers: [QUIN], points: [100] },
  // A title with no age group: the entry's own line says Open, or nothing.
  { event: OPEN, ordinal: 1, divers: [ANA], points: [20, 20] },
  { event: UNTITLED, ordinal: 1, divers: [CLEO], points: [25, 25], group: "Open" },
  { event: UNTITLED, ordinal: 2, divers: [BEA], points: [90, 90], group: "" },
  // None of these counts: exhibition, hidden diver, unpublished meet, the other sex.
  { event: WINTER_FINAL, ordinal: 3, divers: [DINA], points: [99, 99], status: "exhibition" },
  { event: WINTER_FINAL, ordinal: 4, divers: [HIDDEN], points: [98, 98] },
  { event: UNSEEN, ordinal: 1, divers: [EVA], points: [97, 97] },
  { event: BOYS, ordinal: 1, divers: [MAX], points: [96, 96] },
  // Two synchro pairs; a pair is one result.
  { event: SYNCHRO, ordinal: 1, divers: [PAT, QUIN], points: [80, 80] },
  { event: SYNCHRO, ordinal: 2, divers: [ANA, BEA], points: [70, 70] },
];

function seed(): string[] {
  const meets = [AUTUMN, WINTER, DRAFT];
  const events = [
    FINAL,
    PRELIM,
    WINTER_FINAL,
    SYNCHRO,
    BOYS,
    UNSEEN,
    CLEO_PRELIM,
    C1_PRELIM,
    C_FINAL,
    OPEN,
    UNTITLED,
    CARRY_FINAL,
    C_DIRECT_FINAL,
    SHORT_PRELIM,
  ];
  const statements = [
    ...meets.flatMap((m, i) => [
      `INSERT INTO source_file (id, url, sha256, fetched_at, kind, parser_version, status, raw_key, problems) VALUES ('${m.slug}', 'https://example.org/${i}.pdf', '${m.slug}', '2026-03-02T00:00:00Z', 'iss_booklet', '1.4.0', 'ingested', '${i}.pdf', '[]')`,
      `INSERT INTO meet (id, slug, name, city, venue, start_date, end_date, published, source_file_id) VALUES ('m${i}', '${m.slug}', 'Meet ${i}', NULL, NULL, '${m.date}', '${m.date}', ${m.published ?? 1}, '${m.slug}')`,
    ]),
    `INSERT INTO club (id, code, name) VALUES ('${CLUB}', 'CLUBA', 'Club A')`,
    ...[ANA, BEA, CLEO, DINA, EVA, HIDDEN, MAX, PAT, QUIN].flatMap((id, i) => [
      `INSERT INTO diver (id, display_name, sex, hidden) VALUES ('${id}', 'DIVER, ${i}', 'F', ${id === HIDDEN ? 1 : 0})`,
      `INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES ('al-${id}', '${id}', 'DIVER, ${i}', 'DIVER, ${i}')`,
    ]),
    ...events.map(
      (e, i) =>
        `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES ('e${i}', 'm${meets.indexOf(e.meet)}', ${e.ordinal}, ${i}, 'Event ${i}', '${e.sex ?? "F"}', '${e.ageGroup ?? "13-14"}', '${e.apparatus ?? "1m"}', '${e.round ?? "final"}')`,
    ),
  ];
  ENTRIES.forEach((entry, n) => {
    const carried = entry.carried ?? null;
    let running = carried ?? 0;
    const dives = entry.points.map((points, i) => {
      running += points;
      return `('n${n}', ${i + 1}, '10${i + 1}C', NULL, NULL, 1.5, '[6,6,6]', NULL, ${points}, ${running}, 1, 1, 'ok')`;
    });
    const club = entry.club === undefined ? `'${CLUB}'` : "NULL";
    statements.push(
      `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status) VALUES ('n${n}', 'e${events.indexOf(entry.event)}', ${entry.ordinal}, ${n}, '${entry.group ?? "G"}', ${club}, '${entry.rawClub ?? "CLUBA"}', 1, ${carried}, ${running}, '${entry.status ?? "ranked"}')`,
      ...entry.divers.map(
        (id, position) =>
          `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('n${n}', ${position}, '${id}', 'al-${id}', 'DIVER')`,
      ),
      `INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status) VALUES ${dives.join(",")}`,
    );
  });
  return statements;
}

describe("progress chart and places of a personal best", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let headers: Record<string, string>;

  const get = async (path: string) => {
    const res = await worker.fetch(path, { headers });
    return { status: res.status, text: await res.text() };
  };
  const places = async (diver: string, meet: Meet, event: number, entry: number) => {
    const { status, text } = await get(
      `/api/v1/athletes/${diver}/places/${meet.slug}/${event}/${entry}`,
    );
    if (status !== 200) return status;
    const { ageGroup, club } = JSON.parse(text);
    return { ageGroup, club };
  };

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("progress-test-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
      ownerEmail: "owner@example.com",
    });
    for (const statement of seed()) await worker.db.prepare(statement).run();
    headers = {
      "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
    };
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test("a line holds only comparable totals, oldest first, and needs two", async () => {
    const { progress } = JSON.parse((await get(`/api/v1/athletes/${ANA}`)).text);
    expect(
      progress.map((line: { dives: number; results: Array<{ entry: { total: number } }> }) => [
        line.dives,
        line.results.map((r) => r.entry.total),
      ]),
    ).toEqual([[2, [60, 70]]]);
  });

  test("places count comparable results only, ties sharing one", async () => {
    // Two-dive 1 m girls 13-14: Cleo 95, Ana 70, Bea 70, Ana 60.
    expect(await places(ANA, WINTER, 2, 1)).toEqual({
      ageGroup: { place: 2, of: 4, tied: true },
      club: { name: "CLUBA", place: 2, of: 3, tied: false },
    });
    // A club only printed by name is its own club.
    expect(await places(BEA, WINTER, 11, 1)).toEqual({
      ageGroup: { place: 2, of: 4, tied: true },
      club: { name: "PRINTED", place: 1, of: 1, tied: false },
    });
    // Three dives: Ana's prelim alone.
    expect(await places(ANA, WINTER, 1, 1)).toEqual({
      ageGroup: { place: 1, of: 1, tied: false },
      club: { name: "CLUBA", place: 1, of: 1, tied: false },
    });
  });

  test("a C final that carries C1 prelim dives has its place in group C", async () => {
    const clubA = (place: number) => ({
      ageGroup: { place, of: 2, tied: false },
      club: { name: "CLUBA", place, of: 2, tied: false },
    });
    expect(await places(CLEO, WINTER, 7, 1)).toEqual(clubA(1));
    expect(await places(ANA, WINTER, 10, 1)).toEqual(clubA(2));
  });

  test("the entry's printed group places a result whose title has none; with neither, no place", async () => {
    const place = (n: number) => ({ place: n, of: 2, tied: false });
    expect(await places(CLEO, WINTER, 8, 1)).toMatchObject({ ageGroup: place(1) });
    expect(await places(ANA, AUTUMN, 8, 1)).toMatchObject({ ageGroup: place(2) });
    expect(await places(BEA, WINTER, 8, 2)).toBe(404);
  });

  test("a synchro pair is one result, whichever diver asks", async () => {
    const second = {
      ageGroup: { place: 2, of: 2, tied: false },
      club: { name: "CLUBA", place: 2, of: 2, tied: false },
    };
    expect(await places(ANA, WINTER, 3, 2)).toEqual(second);
    expect(await places(BEA, WINTER, 3, 2)).toEqual(second);
  });

  test("results that cannot be compared have no places", async () => {
    expect(await places(DINA, WINTER, 2, 3)).toBe(404);
    expect(await places(HIDDEN, WINTER, 2, 4)).toBe(404);
    expect(await places(EVA, DRAFT, 1, 1)).toBe(404);
    // Another diver's result.
    expect(await places(ANA, WINTER, 9, 1)).toBe(404);
    // Fewer dives than the event's others.
    expect(await places(QUIN, WINTER, 2, 5)).toBe(404);
  });

  test("the web pages: chart, a tap on a best, and the places", async () => {
    const athlete = (await get(`/athletes/${ANA}?lang=en`)).text;
    expect(athlete).toContain('<details class="board-card progress">');
    expect(athlete).toContain("2 results, from 60.00 points");
    const place = `/athletes/${ANA}/bests/${WINTER.slug}/2/1`;
    expect((await get(`/athletes/${ANA}/bests?lang=en`)).text).toContain(`href="${place}"`);
    const page = (await get(`${place}?lang=fr`)).text;
    expect(page).toContain("<span>Dans le club CLUBA</span> <strong>Rang 2 sur 3</strong>");
    expect(page).toContain("<strong>Rang 2 sur 4 · égalité</strong>");
    expect(page).toContain("parmi les résultats dans DiveTen");
    expect((await get(`/athletes/${DINA}/bests/${WINTER.slug}/2/3`)).status).toBe(404);
  });

  // Last: it merges divers, hides one and publishes the draft meet.
  test("the club and place pages are served from stored copies until a merge undo, hide or publish", async () => {
    // One diver stored twice: a final that carries a prelim dive under one id, the prelim under the
    // other. Its two-dive 96 counts only while the two are merged.
    const [FINAL_ID, PRELIM_ID] = [uuid(10), uuid(11)];
    const extra = [
      [FINAL_ID, "DIVER, 10", "x1", CARRY_FINAL, 50, 46],
      [PRELIM_ID, "DIVER, 11", "x2", CLEO_PRELIM, null, 50],
    ] as const;
    for (const [diver, name, entry, event, carried, points] of extra) {
      const eventId = await worker.db
        .prepare("SELECT id FROM event WHERE meet_id = 'm1' AND source_ordinal = ?")
        .bind(event.ordinal)
        .first<string>("id");
      const total = (carried ?? 0) + points;
      for (const statement of [
        `INSERT INTO diver (id, display_name, sex, hidden) VALUES ('${diver}', '${name}', 'F', 0)`,
        `INSERT INTO diver_alias (id, diver_id, raw_name, normalized) VALUES ('al-${diver}', '${diver}', '${name}', '${name}')`,
        `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, carried_total, total, status) VALUES ('${entry}', '${eventId}', 9, 90, 'G', '${CLUB}', 'CLUBA', 2, ${carried}, ${total}, 'ranked')`,
        `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('${entry}', 0, '${diver}', 'al-${diver}', 'DIVER')`,
        `INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status) VALUES ('${entry}', 1, '101C', NULL, NULL, 1.5, '[6,6,6]', NULL, ${points}, ${total}, 1, 1, 'ok')`,
      ]) {
        await worker.db.prepare(statement).run();
      }
    }
    await worker.db.prepare("UPDATE data_version SET version = version + 1 WHERE id = 1").run();

    const adminPost = async (path: string, body: unknown) => {
      const res = await worker.fetch(path, {
        method: "POST",
        headers: {
          "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "owner@example.com" }),
          "content-type": "application/json",
          origin: worker.url.origin,
        },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
    };
    const athletes = async (): Promise<string[]> =>
      JSON.parse((await get(`/api/v1/clubs/${CLUB}`)).text).athletes.map(
        (a: { name: string }) => a.name,
      );
    const clubPage = async () => (await get(`/clubs/${CLUB}`)).text;
    const anaPlaces = () => places(ANA, WINTER, 2, 1);
    const placePage = async () =>
      (await get(`/athletes/${ANA}/bests/${WINTER.slug}/2/1?lang=fr`)).text;
    // Every view of Ana's place and of the club, web and API.
    const expectViews = async (
      names: { listed: string[]; absent: string[] },
      ageGroup: [number, number],
      club: [number, number],
    ) => {
      const listed = await athletes();
      const html = await clubPage();
      for (const name of names.listed) {
        expect(listed).toContain(name);
        expect(html).toContain(name);
      }
      for (const name of names.absent) {
        expect(listed).not.toContain(name);
        expect(html).not.toContain(name);
      }
      expect(await anaPlaces()).toMatchObject({
        ageGroup: { place: ageGroup[0], of: ageGroup[1] },
        club: { place: club[0], of: club[1] },
      });
      const page = await placePage();
      expect(page).toContain(`Rang ${ageGroup[0]} sur ${ageGroup[1]}`);
      expect(page).toContain(
        `<span>Dans le club CLUBA</span> <strong>Rang ${club[0]} sur ${club[1]}`,
      );
    };
    // Replaces a stored copy's body under its own tag, so only a rebuild restores the rows.
    const tamper = async (key: string, body: string) => {
      const meta = (await worker.raw.head(key))?.customMetadata;
      expect(meta).toBeDefined();
      await worker.raw.put(key, body, { customMetadata: meta });
    };
    const clubKey = `derived/club-page/${CLUB}.json`;

    // Stored apart: the carried final counts nowhere.
    const split = { listed: ["DIVER, 2", "DIVER, 10", "DIVER, 11"], absent: ["DIVER, 4"] };
    await expectViews(split, [2, 4], [2, 3]);

    await adminPost(`/admin/api/divers/${PRELIM_ID}/merge`, { keepDiverId: FINAL_ID });
    await expectViews(
      { listed: ["DIVER, 2", "DIVER, 10"], absent: ["DIVER, 4", "DIVER, 11"] },
      [3, 5],
      [3, 4],
    );

    const undoId = await worker.db.prepare("SELECT id FROM diver_merge_undo").first<number>("id");
    await adminPost(`/admin/api/merges/${undoId}/undo`, {});
    await expectViews(split, [2, 4], [2, 3]);

    // Both copies are what the next view reads: altered ones show until the data changes.
    const [pool] = (await worker.raw.list({ prefix: "derived/place-pool/1m/F/13" })).objects;
    expect(pool).toBeDefined();
    const stored = JSON.parse((await (await worker.raw.get(clubKey))?.text()) ?? "{}");
    await tamper(clubKey, JSON.stringify({ ...stored, athletes: [] }));
    await tamper(pool?.key ?? "", "{}");
    expect(await athletes()).toEqual([]);
    expect(await anaPlaces()).toMatchObject({ ageGroup: { place: 1, of: 0 } });

    await adminPost(`/admin/api/divers/${CLEO}/hide`, {});
    await expectViews(
      { listed: ["DIVER, 10", "DIVER, 11"], absent: ["DIVER, 2", "DIVER, 4"] },
      [1, 3],
      [1, 2],
    );
    expect(await (await worker.raw.get(clubKey))?.text()).not.toContain("DIVER, 2");

    // The draft meet holds a higher two-dive total.
    await adminPost(`/admin/api/meets/${DRAFT.slug}/publish`, { published: true });
    await expectViews(
      { listed: ["DIVER, 4", "DIVER, 10", "DIVER, 11"], absent: ["DIVER, 2"] },
      [2, 4],
      [2, 3],
    );
  });
});
