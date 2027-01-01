import { DEFAULT_PROVINCE, type Province } from "../src/domain/province.ts";
import { STORED_ROW_CHECKS_SQL, type StoredRowChecks } from "../src/domain/stored-rows.ts";
import { type AdminMeet, listAdminMeets } from "./admin/meets.ts";
import { createDb, executeBatch, publishManyStatements } from "./db.ts";
import type { Bindings } from "./index.ts";
import { openProvinces } from "./province.ts";

/** Unpublished meets that start on or after this day (ISO date) publish by themselves once complete. */
export const AUTO_PUBLISH_FROM = "2026-08-15";

/**
 * A meet that starts before this day (ISO date) never publishes by itself, in any province: the
 * older seasons are stored for the owner, who publishes them in /admin.
 */
export const NEVER_AUTO_PUBLISH_BEFORE = "2010-09-01";

/** The most meets one publish batch changes (the same ceiling as the bulk route in /admin). */
export const PUBLISH_BATCH = 100;

/** The most held meets a reply lists by name; `reasons` counts every held meet. */
const HELD_LIST_LIMIT = 50;

/**
 * Unpublished meets that are a second copy of one the owner unpublished, under another file: they
 * share more than half of the results (same diver, same total) of the smaller of the two.
 */
const COPIES_OF_HIDDEN_SQL = `WITH hidden AS (
    SELECT DISTINCT m.id AS meet_id, ed.diver_id, en.total
    FROM data_fix_log f
    JOIN meet m ON m.id = f.id AND m.published = 0
    JOIN event ev ON ev.meet_id = m.id
    JOIN entry en ON en.event_id = ev.id
    JOIN entry_diver ed ON ed.entry_id = en.id
    WHERE f.fix = 'owner' AND f.kind = 'hide'
  ), shared AS (
    SELECT DISTINCT h.meet_id AS hidden_id, ev.meet_id AS copy_id, h.diver_id, h.total
    FROM hidden h
    JOIN entry_diver ed ON ed.diver_id = h.diver_id
    JOIN entry en ON en.id = ed.entry_id AND en.total = h.total
    JOIN event ev ON ev.id = en.event_id AND ev.meet_id <> h.meet_id
  )
  SELECT m.slug
  FROM (SELECT hidden_id, copy_id, COUNT(*) AS n FROM shared GROUP BY hidden_id, copy_id) s
  JOIN meet m ON m.id = s.copy_id AND m.published = 0
  WHERE 2 * s.n > MIN(
    (SELECT COUNT(*) FROM hidden WHERE meet_id = s.hidden_id),
    (SELECT COUNT(*) FROM (
      SELECT DISTINCT ed.diver_id, en.total
      FROM event ev
      JOIN entry en ON en.event_id = ev.id
      JOIN entry_diver ed ON ed.entry_id = en.id
      WHERE ev.meet_id = s.copy_id)))`;

/** The names of the last publish run's meets, so a retried call still reports them. */
const LAST_RUN_KEY = "publish/last-run.json";

interface PublishedMeet {
  slug: string;
  name: string;
}

export interface PublishReply {
  /** Meets this run changed from unpublished to published. */
  published: number;
  /** Those meets. */
  publishedMeets: PublishedMeet[];
  /** Unpublished meets in scope that failed a rule and stay unpublished. */
  held: number;
  /** Unpublished meets the step never touches: see `outOfScopeReasons`. */
  outOfScope: number;
  /** Published meets that start on or after AUTO_PUBLISH_FROM, left as they are. */
  alreadyPublished: number;
  /** Meets left alone per reason (`scopeReason`, or why it was unpublished); adds up to `outOfScope`. */
  outOfScopeReasons: Record<string, number>;
  /** Held meets per reason, over all held meets. */
  reasons: Record<string, number>;
  /** The first 50 held meets, newest start date first. */
  heldMeets: { slug: string; name: string; reasons: string[] }[];
  /** Counts over stored rows, read after publishing; null when they could not be read. */
  storedRows: StoredRowChecks | null;
}

/**
 * The source host of a meet read from the federation's results database. Its pages print no judge
 * marks and no rank, so the owner publishes such a meet by hand.
 */
const DATABASE_SOURCE = "integratedsports.net";

/**
 * Why the step never touches an unpublished meet, or null when the meet is in scope.
 * `openedProvince` marks a meet of a province other than Quebec that everyone may read: every
 * season of it from NEVER_AUTO_PUBLISH_BEFORE on publishes.
 */
export function scopeReason(meet: AdminMeet, openedProvince = false): string | null {
  if (meet.source === DATABASE_SOURCE) return "results database";
  if (meet.startDate === null) return "no start date";
  if (meet.startDate < NEVER_AUTO_PUBLISH_BEFORE) {
    return `starts before ${NEVER_AUTO_PUBLISH_BEFORE}`;
  }
  if (meet.startDate < AUTO_PUBLISH_FROM && !openedProvince) {
    return `starts before ${AUTO_PUBLISH_FROM}`;
  }
  return null;
}

/**
 * Why a meet in scope is not ready, in order: `unparsed`, `no events`, each non-zero check by its
 * key, then `parse problems`. Empty means ready. It applies the rule of the admin page's
 * `meetReviewCount` (web/public/admin/admin.js): every non-zero value of `checks` and a non-zero
 * `problems` fail a meet, so a check added to the admin list is covered with no edit here.
 */
export function heldReasons(meet: AdminMeet, hasFingerprint: boolean): string[] {
  const reasons: string[] = [];
  if (!hasFingerprint) reasons.push("unparsed");
  if (meet.events === 0) reasons.push("no events");
  for (const [key, count] of Object.entries(meet.checks)) if (count > 0) reasons.push(key);
  if (meet.problems > 0) reasons.push("parse problems");
  return reasons;
}

/**
 * Publishes every unpublished meet that is parsed, has an event, passes the admin Meets list's own
 * checks and starts on or after AUTO_PUBLISH_FROM, or on any date from
 * NEVER_AUTO_PUBLISH_BEFORE on in a province that
 * `PROVINCES_PUBLIC` opens, except a meet from the results database, a meet the owner or a data
 * fix unpublished and a second copy of a meet the owner unpublished. Never unpublishes and never
 * touches a meet outside the scope. It also
 * counts the published meets that start on or after AUTO_PUBLISH_FROM and changes none of them.
 * Changes only `meet.published` and the data version in D1, one batch per at most PUBLISH_BATCH
 * meets; nothing is written when no meet is ready. The admin checks copy in R2 may be refreshed,
 * but the change log rows (`results_change`) are kept for the next admin load.
 * `run` names the caller's publish run: the reply lists what every call of that run published, so a
 * call retried after a lost reply still names the meets. Their names go to R2 before they publish.
 */
export async function publishReadyMeets(
  env: Pick<Bindings, "DB" | "RAW" | "PROVINCES_PUBLIC" | "OWNER_EMAIL">,
  run?: string,
): Promise<PublishReply> {
  const meets = await listAdminMeets(env.DB, env.RAW, { keepChangeLog: true });
  const rows = (
    await env.DB.prepare(
      `SELECT slug, province, results_fingerprint IS NULL AS unparsed,
         id IN (SELECT id FROM data_fix_log WHERE kind = 'hide' AND fix = 'owner') AS hidden,
         id IN (SELECT id FROM data_fix_log WHERE kind = 'hide' AND fix <> 'owner') AS copy
       FROM meet`,
    ).all<{ slug: string; province: Province; unparsed: number; hidden: number; copy: number }>()
  ).results;
  // Why a meet was unpublished on purpose; it stays so, in an opened province too.
  const leftAlone = new Map<string, string>();
  for (const { slug } of (await env.DB.prepare(COPIES_OF_HIDDEN_SQL).all<{ slug: string }>())
    .results) {
    leftAlone.set(slug, "copy of a meet the owner unpublished");
  }
  for (const row of rows) {
    if (row.hidden) leftAlone.set(row.slug, "unpublished by the owner");
    else if (row.copy) leftAlone.set(row.slug, "second copy");
  }
  const unparsed = new Set(rows.filter((row) => row.unparsed).map((row) => row.slug));
  // What an account that is not the owner reads; Quebec's older meets stay the owner's to publish.
  const everyone = openProvinces(env, undefined);
  const inOpenedProvince = new Set(
    rows
      .filter((row) => row.province !== DEFAULT_PROVINCE && everyone.includes(row.province))
      .map((row) => row.slug),
  );

  let outOfScope = 0;
  const outOfScopeReasons: Record<string, number> = {};
  const ready: PublishedMeet[] = [];
  const heldMeets: PublishReply["heldMeets"] = [];
  const reasons: Record<string, number> = {};
  let held = 0;
  let alreadyPublished = 0;
  for (const meet of meets) {
    if (meet.published) {
      if (scopeReason(meet) === null) alreadyPublished++;
      continue;
    }
    const outside = leftAlone.get(meet.slug) ?? scopeReason(meet, inOpenedProvince.has(meet.slug));
    if (outside !== null) {
      outOfScope++;
      outOfScopeReasons[outside] = (outOfScopeReasons[outside] ?? 0) + 1;
      continue;
    }
    const why = heldReasons(meet, !unparsed.has(meet.slug));
    if (why.length === 0) {
      ready.push({ slug: meet.slug, name: meet.name });
      continue;
    }
    held++;
    for (const reason of why) reasons[reason] = (reasons[reason] ?? 0) + 1;
    if (heldMeets.length < HELD_LIST_LIMIT) {
      heldMeets.push({ slug: meet.slug, name: meet.name, reasons: why });
    }
  }

  // The names only serve the log: R2 trouble is logged and never stops a publish.
  let publishedMeets = ready;
  if (run !== undefined) {
    try {
      const last = await (await env.RAW.get(LAST_RUN_KEY))?.json<{
        run: string;
        meets: PublishedMeet[];
      }>();
      if (last?.run === run) {
        // Names are saved before the D1 write, so only those it did publish count.
        const done = new Set(meets.filter((meet) => meet.published).map((meet) => meet.slug));
        publishedMeets = [...last.meets.filter((meet) => done.has(meet.slug)), ...ready];
      }
      if (ready.length > 0) {
        await env.RAW.put(LAST_RUN_KEY, JSON.stringify({ run, meets: publishedMeets }));
      }
    } catch (error) {
      console.error("The publish run's meet names could not be kept", error);
    }
  }
  const db = createDb(env.DB);
  for (let i = 0; i < ready.length; i += PUBLISH_BATCH) {
    const slugs = ready.slice(i, i + PUBLISH_BATCH).map((meet) => meet.slug);
    await executeBatch(env.DB, publishManyStatements(db, slugs, 1));
  }

  // A count that cannot be read is reported as unread, never as a failed publish.
  const storedRows = await env.DB.prepare(STORED_ROW_CHECKS_SQL)
    .first<StoredRowChecks>()
    .catch((error: unknown) => {
      console.error("Stored-row checks could not be read", error);
      return null;
    });

  return {
    published: publishedMeets.length,
    publishedMeets,
    held,
    outOfScope,
    alreadyPublished,
    outOfScopeReasons,
    reasons,
    heldMeets,
    storedRows,
  };
}
