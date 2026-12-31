import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { storeBookletAtomic } from "../worker/store.ts";
import { createTestWorker } from "./helpers/worker.ts";

const migrations = join(resolve(import.meta.dir, ".."), "db/migrations");
const fix = readFileSync(join(migrations, "0032_ontario_repairs.sql"), "utf8");

const TITLE_VENUE = "746dee83fd83dc7a0a03ac119ef871b860b1f59d56ce601fa8401831c40f3abb";
const APPENDED = "b926e6d883b2282a88adc3fcf7583f2f08a4c0d4afd7814dbf5700369c3264b5";
const APPENDED_MEETS_OWN = "d29ded684626de0acbcdbb8f11441276f6ca9ce9100d292c8e20e7e236b4d24e";

/** The listed results of the two joins: pair, side, booklet, line, total. */
const LISTED = [
  ...fix.matchAll(/\((1|2), '(goes|keep)', '([0-9a-f]{64})', (\d+), ([\d.]+)\)/g),
].map(([, pair, side, sha, line, total]) => ({
  diver: `${side}${pair}`,
  sha: sha as string,
  line: Number(line),
  total: Number(total),
}));

const skipped = (count: number) =>
  JSON.stringify(
    Array.from({ length: count }, (_, i) => ({ line: i + 1, reason: "page of another meet" })),
  );

/** Every earlier migration, the three listed files and the listed results, each as listed. */
function seeded(problems: string): Database {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const name of [...new Bun.Glob("*.sql").scanSync(migrations)].sort()) {
    if (name < "0032") db.exec(readFileSync(join(migrations, name), "utf8"));
  }
  const meetOf = (sha: string, stored = "[]") => {
    const id = sha.slice(0, 8);
    if (db.query("SELECT 1 FROM meet WHERE id = ?1").get(id)) return id;
    db.query(
      "INSERT INTO source_file VALUES (?1,?1,?1,'2026-01-01','iss_booklet','1','ingested','k',?2)",
    ).run(sha, stored);
    db.query(
      "INSERT INTO meet (id, slug, name, source_file_id, province) VALUES (?1,?1,'M',?2,'ON')",
    ).run(id, sha);
    db.query("INSERT INTO meet_source (meet_id, source_file_id) VALUES (?1,?2)").run(id, sha);
    return id;
  };
  meetOf(TITLE_VENUE);
  meetOf(APPENDED, problems);
  meetOf(APPENDED_MEETS_OWN);
  db.exec(`INSERT INTO diver (id, display_name, sex) VALUES
    ('goes1','A','F'), ('keep1','B','F'), ('goes2','C','F'), ('keep2','D','F');
    INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
    SELECT 'a-' || id, id, display_name, display_name FROM diver;
    INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
    VALUES ('c1','a-goes1','a-keep1',1,'open'), ('c2','a-goes2','a-keep2',0.7,'open')`);
  LISTED.forEach(({ diver, sha, line, total }, i) => {
    const meet = meetOf(sha);
    const id = `n${i}`;
    db.query(
      "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group, sex) VALUES (?1,?2,?3,1,'T','D','F')",
    ).run(id, meet, i);
    db.query(
      "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES (?1,?1,1,?2,'G',?3,'ranked')",
    ).run(id, line, total);
    db.query(
      "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES (?1,0,?2,'a-' || ?2,'N')",
    ).run(id, diver);
  });
  return db;
}

const state = (db: Database) => ({
  venue: db.query("SELECT venue, edited FROM meet WHERE id = ?1").get(TITLE_VENUE.slice(0, 8)),
  problems: db
    .query<{ n: number }, [string]>(
      "SELECT json_array_length(problems) AS n FROM source_file WHERE id = ?1",
    )
    .get(APPENDED)?.n,
  divers: db.query("SELECT id FROM diver ORDER BY id").all(),
  candidates: db.query("SELECT status FROM merge_candidate ORDER BY id").all(),
});

test("0033 moves a later booklet's Thunder Bay club to the one 0026 joined the label to", () => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const files = [...new Bun.Glob("*.sql").scanSync(migrations)].sort();
  const run = (from: string, to: string) => {
    for (const name of files) {
      if (name >= from && name < to) db.exec(readFileSync(join(migrations, name), "utf8"));
    }
  };
  run("0000", "0020");
  // Stored before provinces: a booklet 0026 lists for the label, a TBDC one and a Quebec one.
  const listed = "23a8b8475a55cd5f543dd319dd2269069a973fcdbc2962dfeecb87ee49f891c2";
  const meets = [
    ["m1", listed, "London, Ontario"],
    ["m2", "tbdc", "Thunder Bay, Ontario"],
    ["m3", "quebec", "Montreal, QC"],
  ];
  for (const [id, sha, venue] of meets) {
    db.query(
      "INSERT INTO source_file VALUES (?1,?1,?2,'2026-01-01','iss_booklet','1','ingested','k','[]')",
    ).run(id as string, sha as string);
    db.query(
      "INSERT INTO meet (id, slug, name, venue, source_file_id) VALUES (?1,?1,'M',?2,?1)",
    ).run(id as string, venue as string);
  }
  db.exec(`INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group)
      VALUES ('e1','m1',1,1,'T','A'), ('e2','m2',1,1,'T','A'), ('e3','m3',1,1,'T','A');
    INSERT INTO club (id, code, name) VALUES ('old','THUNDER BA','THUNDER BA'), ('tbdc','TBDC','TBDC');
    INSERT INTO club_alias (club_id, raw_code, normalized)
      VALUES ('old','THUNDER BA','THUNDER BA'), ('tbdc','TBDC','TBDC');
    INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, total, status)
      VALUES ('n1','e1',1,2,'G','old','THUNDER BA',10,'ranked'), ('n2','e2',1,2,'G','tbdc','TBDC',11,'ranked'),
             ('n3','e3',1,2,'G','old','THUNDER BA',12,'ranked')`);
  run("0020", "0033");
  // A booklet stored since: no Ontario label, so it made a club of its own.
  db.exec(`INSERT INTO club (id, code, name, province) VALUES ('new','THUNDER BA','THUNDER BA','ON');
    INSERT INTO club_alias (club_id, raw_code, normalized, province)
      VALUES ('new','THUNDER BA','THUNDER BA','ON');
    INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, club_id, raw_club, total, status)
      VALUES ('n4','e1',2,3,'G','new','THUNDER BA',13,'ranked')`);
  const version = () =>
    db.query<{ v: number }, []>("SELECT results_version AS v FROM data_version").get()?.v ?? 0;
  const before = version();
  run("0033", "0034");
  expect(version()).toBe(before + 1);
  // The stored meet checks recompute the meets of both clubs.
  const touched = db
    .query<{ touched: string }, [number]>("SELECT touched FROM results_change WHERE version = ?1")
    .get(before + 1)?.touched;
  const change: { clubs?: string[] } = JSON.parse(touched ?? "{}");
  expect(change.clubs?.sort()).toEqual(["new", "tbdc"]);
  expect(db.query("SELECT DISTINCT club_id FROM entry").all()).toEqual([{ club_id: "tbdc" }]);
  expect(db.query("SELECT id FROM club").all()).toEqual([{ id: "tbdc" }]);
  // The Quebec reading of the label stays and the Ontario one joins it.
  expect(
    db
      .query(
        "SELECT club_id, province, raw_code FROM club_alias WHERE normalized = 'THUNDER BA' ORDER BY province",
      )
      .all(),
  ).toEqual([
    { club_id: "tbdc", province: "ON", raw_code: "THUNDER BA (ON)" },
    { club_id: "tbdc", province: "QC", raw_code: "THUNDER BA" },
  ]);
  expect(
    db.query("SELECT kind, COUNT(*) AS n FROM data_fix_log WHERE fix = '0033' GROUP BY kind").all(),
  ).toEqual([
    { kind: "merge-alias", n: 1 },
    { kind: "merge-club", n: 1 },
    { kind: "merge-result", n: 1 },
  ]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

test("a re-read keeps the club that holds a label in two provinces", async () => {
  const worker = await createTestWorker();
  try {
    // A meet of a third province: its own province finds no label of that club.
    const store = (total: number, parserVersion: string, reread: boolean) =>
      storeBookletAtomic(
        worker.db,
        {
          url: "https://example.org/fictif.pdf",
          sha256: "ab".repeat(32),
          fetchedAt: "2026-01-01T00:00:00Z",
          parserVersion,
        },
        {
          meet: {
            name: "Fictif",
            venue: "Bassin Fictif, Winnipeg, MB",
            startDate: "2019-06-01",
            endDate: "2019-06-02",
          },
          events: [
            {
              line: 1,
              title: "Boys A 1 M Finals",
              sex: "M",
              ageGroup: "A",
              apparatus: "1m",
              round: "final",
              judges: 5,
              entries: [
                {
                  line: 2,
                  rank: 1,
                  status: "ranked",
                  divers: ["FICTIF, UN"],
                  group: "A",
                  club: "THUNDER BA",
                  total,
                  carriedTotal: 0,
                  dives: [],
                },
              ],
            },
          ],
          problems: [],
        },
        { reread },
      );
    await store(10, "1.0.0", false);
    await worker.db.batch([
      worker.db.prepare(
        "INSERT INTO club (id, code, name, province) VALUES ('tbdc','TBDC','TBDC','ON')",
      ),
      worker.db.prepare("UPDATE entry SET club_id = 'tbdc'"),
      worker.db.prepare("DELETE FROM club_alias"),
      worker.db.prepare("DELETE FROM club WHERE id <> 'tbdc'"),
      worker.db.prepare(
        "INSERT INTO club_alias (club_id, raw_code, normalized, province) VALUES ('tbdc','THUNDER BA','THUNDER BA','QC'), ('tbdc','THUNDER BA (ON)','THUNDER BA','ON')",
      ),
    ]);
    await store(11, "1.0.1", true);
    expect((await worker.db.prepare("SELECT id FROM club").all()).results).toEqual([
      { id: "tbdc" },
    ]);
    expect((await worker.db.prepare("SELECT total, club_id FROM entry").all()).results).toEqual([
      { total: 11, club_id: "tbdc" },
    ]);
  } finally {
    await worker.dispose();
  }
});

test("0033 changes nothing on an empty database", () => {
  const db = new Database(":memory:");
  for (const name of [...new Bun.Glob("*.sql").scanSync(migrations)].sort()) {
    if (name < "0034") db.exec(readFileSync(join(migrations, name), "utf8"));
  }
  expect(db.query("SELECT COUNT(*) AS n FROM data_fix_log WHERE fix = '0033'").get()).toEqual({
    n: 0,
  });
  expect(db.query("SELECT COUNT(*) AS n FROM club").get()).toEqual({ n: 0 });
  db.close();
});

const fcdcJoin = readFileSync(join(migrations, "0035_ontario_fcdc_join_all_results.sql"), "utf8");

/** Every earlier migration and the three listed results, one athlete under two records. */
function seededFcdc(): Database {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const name of [...new Bun.Glob("*.sql").scanSync(migrations)].sort()) {
    if (name < "0034") db.exec(readFileSync(join(migrations, name), "utf8"));
  }
  const listed = [...fcdcJoin.matchAll(/\('(goes|keep)', '([0-9a-f]{64})', (\d+), ([\d.]+)\)/g)];
  const sha = listed[0]?.[2] as string;
  db.query(
    "INSERT INTO source_file VALUES (?1,?1,?1,'2026-01-01','iss_booklet','1','ingested','k','[]')",
  ).run(sha);
  db.query(
    "INSERT INTO meet (id, slug, name, source_file_id, province) VALUES ('m','m','M',?1,'ON')",
  ).run(sha);
  db.exec(`INSERT INTO diver (id, display_name, sex) VALUES ('goes','A','F'), ('keep','B','F');
    INSERT INTO diver_alias (id, diver_id, raw_name, normalized)
    SELECT 'a-' || id, id, display_name, display_name FROM diver;
    INSERT INTO merge_candidate (id, alias_a, alias_b, score, status)
    VALUES ('c','a-goes','a-keep',0.9375,'open')`);
  listed.forEach(([, side, , line, total], i) => {
    db.query(
      "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group, sex) VALUES (?1,'m',?2,1,'T','B','F')",
    ).run(`n${i}`, i);
    db.query(
      "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES (?1,?1,1,?2,'G',?3,'ranked')",
    ).run(`n${i}`, Number(line), Number(total));
    db.query(
      "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES (?1,0,?2,'a-' || ?2,'N')",
    ).run(`n${i}`, side as string);
  });
  return db;
}

/** One more result of the record that goes, in another event of the listed meet or in the same one. */
function addResult(db: Database, event: string): void {
  if (event === "other") {
    db.exec(
      "INSERT INTO event (id, meet_id, source_ordinal, source_line, title, age_group, sex) VALUES ('other','m',9,1,'T','B','F')",
    );
  }
  db.query(
    "INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status) VALUES ('more',?1,2,999999,'G',1,'ranked')",
  ).run(event);
  db.exec(
    "INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name) VALUES ('more',0,'goes','a-goes','N')",
  );
}

test("0035 joins the two records of one athlete with all their results, undoably", () => {
  const db = seededFcdc();
  addResult(db, "other");
  db.exec(fcdcJoin);
  expect(db.query("SELECT id FROM diver").all()).toEqual([{ id: "keep" }]);
  expect(db.query("SELECT COUNT(*) AS n FROM entry_diver WHERE diver_id = 'keep'").get()).toEqual({
    n: 4,
  });
  expect(db.query("SELECT status FROM merge_candidate").all()).toEqual([{ status: "merged" }]);
  expect(db.query("SELECT kept_id, discarded_id FROM diver_merge_undo").all()).toEqual([
    { kept_id: "keep", discarded_id: "goes" },
  ]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

test("0035 leaves a pair that met in one event", () => {
  const db = seededFcdc();
  // The third listed result's event is the kept record's.
  addResult(db, "n2");
  db.exec(fcdcJoin);
  expect(db.query("SELECT COUNT(*) AS n FROM diver").get()).toEqual({ n: 2 });
  db.close();
});

test("0035 leaves a pair /admin rejected", () => {
  const db = seededFcdc();
  db.exec("UPDATE merge_candidate SET status = 'rejected'");
  db.exec(fcdcJoin);
  expect(db.query("SELECT id FROM diver ORDER BY id").all()).toEqual([
    { id: "goes" },
    { id: "keep" },
  ]);
  expect(db.query("SELECT COUNT(*) AS n FROM data_fix_log WHERE fix = '0035'").get()).toEqual({
    n: 0,
  });
  db.close();
});

test("0032 sets the printed venue, clears the appended pages and joins the two pairs", () => {
  expect(LISTED).toHaveLength(6);
  const db = seeded(skipped(44));
  const before = db.query<{ v: number }, []>("SELECT version AS v FROM data_version").get()?.v ?? 0;
  db.exec(fix);
  expect(state(db)).toEqual({
    venue: { venue: "TPASC", edited: 1 },
    problems: 0,
    divers: [{ id: "keep1" }, { id: "keep2" }],
    candidates: [{ status: "merged" }, { status: "merged" }],
  });
  expect(
    db.query("SELECT kind, COUNT(*) AS n FROM data_fix_log WHERE fix = '0032' GROUP BY kind").all(),
  ).toEqual([
    { kind: "join-diver", n: 2 },
    { kind: "problems", n: 1 },
    { kind: "venue", n: 1 },
  ]);
  expect(db.query("SELECT version AS v FROM data_version").get()).toEqual({ v: before + 1 });
  expect(
    db.query("SELECT kept_id, discarded_id FROM diver_merge_undo ORDER BY resolution_key").all(),
  ).toEqual([
    { kept_id: "keep1", discarded_id: "goes1" },
    { kept_id: "keep2", discarded_id: "goes2" },
  ]);
  // The stored meet checks recompute the two repaired meets and the joined records' meets.
  const touched = JSON.parse(
    db
      .query<{ touched: string }, []>(
        "SELECT touched FROM results_change ORDER BY version DESC LIMIT 1",
      )
      .get()?.touched ?? "{}",
  ) as { meets: string[]; divers: string[] };
  expect(touched.meets.sort()).toEqual([TITLE_VENUE.slice(0, 8), APPENDED.slice(0, 8)].sort());
  expect(touched.divers.sort()).toEqual(["goes1", "goes2", "keep1", "keep2"]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

test("0032 keeps the problem list while the other meet's own booklet is not stored", () => {
  const db = seeded(skipped(44));
  db.query("DELETE FROM meet_source WHERE source_file_id = ?1").run(APPENDED_MEETS_OWN);
  db.query("DELETE FROM meet WHERE source_file_id = ?1").run(APPENDED_MEETS_OWN);
  db.exec(fix);
  expect(state(db).problems).toBe(44);
  db.close();
});

test("0032 leaves a venue, a problem list and a pair that changed since", () => {
  const db = seeded(skipped(43));
  db.query("UPDATE meet SET venue = 'Set by hand', edited = 1 WHERE id = ?1").run(
    TITLE_VENUE.slice(0, 8),
  );
  // The first pair's record that goes has gained a result; the second pair was rejected in /admin.
  db.exec(`INSERT INTO entry (id, event_id, source_ordinal, source_line, group_name, total, status)
      VALUES ('more','n0',2,999999,'G',1,'ranked');
    INSERT INTO entry_diver (entry_id, position, diver_id, alias_id, raw_name)
      SELECT 'more', 0, diver_id, alias_id, raw_name FROM entry_diver WHERE diver_id = 'goes1' LIMIT 1;
    UPDATE merge_candidate SET status = 'rejected' WHERE id = 'c2'`);
  db.exec(fix);
  expect(state(db)).toEqual({
    venue: { venue: "Set by hand", edited: 1 },
    problems: 43,
    divers: [{ id: "goes1" }, { id: "goes2" }, { id: "keep1" }, { id: "keep2" }],
    candidates: [{ status: "open" }, { status: "rejected" }],
  });
  expect(db.query("SELECT COUNT(*) AS n FROM data_fix_log WHERE fix = '0032'").get()).toEqual({
    n: 0,
  });
  db.close();
});
