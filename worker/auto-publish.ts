import { DEFAULT_PROVINCE, type Province } from "../src/domain/province.ts";
import { type AdminMeet, listAdminMeets } from "./admin/meets.ts";
import { createDb, executeBatch, publishManyStatements } from "./db.ts";
import type { Bindings } from "./index.ts";
import { openProvinces } from "./province.ts";

/** Unpublished meets that start on or after this day (ISO date) publish by themselves once complete. */
export const AUTO_PUBLISH_FROM = "2026-08-15";

/** The most meets one publish batch changes (the same ceiling as the bulk route in /admin). */
export const PUBLISH_BATCH = 100;

/** The most held meets a reply lists by name; `reasons` counts every held meet. */
const HELD_LIST_LIMIT = 50;

export interface PublishReply {
  /** Meets this call changed from unpublished to published. */
  published: number;
  /** Unpublished meets in scope that failed a rule and stay unpublished. */
  held: number;
  /** Unpublished meets outside the scope (`scopeReason`) and second copies, never touched. */
  outOfScope: number;
  /** Published meets that start on or after AUTO_PUBLISH_FROM, left as they are. */
  alreadyPublished: number;
  /** Unpublished meets left alone per reason (`scopeReason`); the counts add up to `outOfScope`. */
  outOfScopeReasons: Record<string, number>;
  /** Held meets per reason, over all held meets. */
  reasons: Record<string, number>;
  /** The first 50 held meets, newest start date first. */
  heldMeets: { slug: string; name: string; reasons: string[] }[];
}

/**
 * The source host of a meet read from the federation's results database. Its pages print no judge
 * marks and no rank, so the owner publishes such a meet by hand.
 */
const DATABASE_SOURCE = "integratedsports.net";

/**
 * Why the step never touches an unpublished meet, or null when the meet is in scope.
 * `openedProvince` marks a meet of a province other than Quebec that everyone may read: every
 * season of it publishes.
 */
export function scopeReason(meet: AdminMeet, openedProvince = false): string | null {
  if (meet.source === DATABASE_SOURCE) return "results database";
  if (meet.startDate === null) return "no start date";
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
 * checks and starts on or after AUTO_PUBLISH_FROM, or on any date in a province that
 * `PROVINCES_PUBLIC` opens; a meet from the results database is left to the owner. Never
 * unpublishes and never touches a meet outside the scope. It also
 * counts the published meets that start on or after AUTO_PUBLISH_FROM and changes none of them.
 * Changes only `meet.published` and the data version in D1, one batch per at most PUBLISH_BATCH
 * meets; nothing is written when no meet is ready. The admin checks copy in R2 may be refreshed,
 * but the change log rows (`results_change`) are kept for the next admin load.
 */
export async function publishReadyMeets(
  env: Pick<Bindings, "DB" | "RAW" | "PROVINCES_PUBLIC" | "OWNER_EMAIL">,
): Promise<PublishReply> {
  const meets = await listAdminMeets(env.DB, env.RAW, { keepChangeLog: true });
  const rows = (
    await env.DB.prepare(
      `SELECT slug, province, results_fingerprint IS NULL AS unparsed,
         id IN (SELECT id FROM data_fix_log WHERE kind = 'hide') AS copy
       FROM meet`,
    ).all<{ slug: string; province: Province; unparsed: number; copy: number }>()
  ).results;
  // Second copies of a meet that a data fix unpublished stay so, in an opened province too.
  const copies = new Set(rows.filter((row) => row.copy).map((row) => row.slug));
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
  const ready: string[] = [];
  const heldMeets: PublishReply["heldMeets"] = [];
  const reasons: Record<string, number> = {};
  let held = 0;
  let alreadyPublished = 0;
  for (const meet of meets) {
    if (meet.published) {
      if (scopeReason(meet) === null) alreadyPublished++;
      continue;
    }
    const outside = copies.has(meet.slug)
      ? "second copy"
      : scopeReason(meet, inOpenedProvince.has(meet.slug));
    if (outside !== null) {
      outOfScope++;
      outOfScopeReasons[outside] = (outOfScopeReasons[outside] ?? 0) + 1;
      continue;
    }
    const why = heldReasons(meet, !unparsed.has(meet.slug));
    if (why.length === 0) {
      ready.push(meet.slug);
      continue;
    }
    held++;
    for (const reason of why) reasons[reason] = (reasons[reason] ?? 0) + 1;
    if (heldMeets.length < HELD_LIST_LIMIT) {
      heldMeets.push({ slug: meet.slug, name: meet.name, reasons: why });
    }
  }

  let published = 0;
  const db = createDb(env.DB);
  for (let i = 0; i < ready.length; i += PUBLISH_BATCH) {
    const results = await executeBatch(
      env.DB,
      publishManyStatements(db, ready.slice(i, i + PUBLISH_BATCH), 1),
    );
    published += results[1]?.meta.changes ?? 0;
  }

  return { published, held, outOfScope, alreadyPublished, outOfScopeReasons, reasons, heldMeets };
}
