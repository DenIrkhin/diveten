// GET /ranking, /api/v1/rankings and the club's "best in DiveTen": what the rankings' SQL leaves
// out (unpublished meets, hidden divers, other seasons), the stored copies, and the two languages.
// Every name is invented.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { API_V1_SEED, API_V1_IDS as ids } from "./helpers/api-v1-seed.ts";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
} from "./helpers/worker.ts";

interface ReplyList {
  sex: string | null;
  apparatus: string;
  dives: number;
  rows: Array<{ total: number; athletes: Array<{ name: string }> }>;
}

/** One ranked entry of one diver with one dive, so its total compares. */
const entry = (id: string, event: string, ordinal: number, diver: string, total: number) => [
  `INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, rank, total, status)
   VALUES ('${id}', '${event}', ${ordinal}, ${200 + ordinal}, 'Open', '${ids.clubX}', 'CAVH', 1, ${total}, 'ranked')`,
  `INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name)
   SELECT '${id}', 0, diver_id, id, raw_name FROM diver_alias WHERE diver_id = '${diver}'`,
  `INSERT INTO dive (entry_id, round_no, code, height, diver_positions, dd, scores, penalty, points, running_total, rank_after, performed, check_status)
   VALUES ('${id}', 1, '101C', NULL, NULL, 1.2, '[7,7,7]', NULL, ${total}, ${total}, 1, 1, 'ok')`,
];

const SEED = [
  ...API_V1_SEED,
  `INSERT INTO event (id, meet_id, source_ordinal, source_line, title, sex, age_group, apparatus, round) VALUES
     ('ev-a9', 'meet-a', 9, 90, 'Filles Open 3 m Finale', 'F', 'Open', '3m', 'final'),
     ('ev-b9', 'meet-b', 9, 190, 'Filles Open 3 m Finale', 'F', 'Open', '3m', 'final'),
     ('ev-d9', 'meet-d', 9, 90, 'Filles Open 3 m Finale', 'F', 'Open', '3m', 'final')`,
  // Season 2025-2026: two meets; the unpublished one and the hidden diver must not show.
  ...entry("en-a9-1", "ev-a9", 1, ids.alice, 40),
  ...entry("en-a9-2", "ev-a9", 2, ids.hidden, 99),
  ...entry("en-b9-1", "ev-b9", 1, ids.alice, 45),
  ...entry("en-b9-2", "ev-b9", 2, ids.chloe, 44),
  ...entry("en-d9-1", "ev-d9", 1, ids.chloe, 98),
];

describe("season ranking and best in DiveTen", () => {
  let jwtIssuer: TestJwtIssuer;
  let worker: TestWorker;
  let headers: Record<string, string>;

  const open3m = async (path: string, key: "lists" | "bestInDiveTen") => {
    const res = await worker.fetch(path, { headers });
    const body = (await res.json()) as Record<typeof key, ReplyList[]>;
    return body[key]
      .filter((l) => l.apparatus === "3m" && l.dives === 1)
      .flatMap((l) => l.rows.map((r) => [r.athletes[0].name, r.total]));
  };

  const page = async (path: string) => {
    const res = await worker.fetch(path, { headers });
    expect(res.status).toBe(200);
    return res.text();
  };

  beforeAll(async () => {
    resetWorkerBundleCache();
    jwtIssuer = await createTestJwtIssuer("rankings-test-aud");
    worker = await createTestWorker({
      accessIssuer: jwtIssuer.issuer,
      accessAud: jwtIssuer.audience,
    });
    for (const statement of SEED) await worker.db.prepare(statement).run();
    headers = {
      "cf-access-jwt-assertion": await jwtIssuer.signToken({ email: "parent@example.com" }),
    };
  });

  afterAll(async () => {
    jwtIssuer.close();
    await worker.dispose();
  });

  test("ranks published results of visible divers, and refuses an unknown season", async () => {
    expect(await open3m("/api/v1/rankings", "lists")).toEqual([
      ["COURVILLE, Alice", 45],
      ["VERVILLE, Chloé", 44],
    ]);
    expect(await open3m(`/api/v1/clubs/${ids.clubX}`, "bestInDiveTen")).toEqual([
      ["COURVILLE, Alice", 45],
    ]);
    const unknown = await worker.fetch("/api/v1/rankings?season=1999-2000", { headers });
    expect(unknown.status).toBe(404);
    await unknown.body?.cancel();
  });

  test("the pages name the lists in French and English, never as records", async () => {
    const french = await page("/ranking?group=OPEN&board=3m");
    expect(french).toContain("Classement de la saison");
    // The booklet's own word for them, not one from the event's sex.
    expect(french).toContain("Filles · 1 plongeon");
    expect(french).toContain("COURVILLE, Alice");
    expect(french).not.toContain("CACHÉ");
    expect(await page("/ranking?lang=en")).toContain("Season ranking");

    const club = await page(`/clubs/${ids.clubX}?lang=en`);
    expect(club).toContain("Best in DiveTen");
    expect(await page("/meets")).toContain('href="/ranking"');
  });

  test("a data change rebuilds the stored ranking, in the season it falls in", async () => {
    await worker.db.prepare("UPDATE meet SET start_date = '2026-09-01' WHERE id = 'meet-a'").run();
    await worker.db.prepare("UPDATE data_version SET version = version + 1 WHERE id = 1").run();
    expect(await open3m("/api/v1/rankings?season=2025-2026", "lists")).toEqual([
      ["COURVILLE, Alice", 45],
      ["VERVILLE, Chloé", 44],
    ]);
    expect(await open3m("/api/v1/rankings?season=2026-2027", "lists")).toEqual([
      ["COURVILLE, Alice", 40],
    ]);
  });
});
