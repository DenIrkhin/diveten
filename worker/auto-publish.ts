import { type AdminMeet, listAdminMeets } from "./admin/meets.ts";
import { createDb, executeBatch, publishManyStatements } from "./db.ts";
import type { Bindings } from "./index.ts";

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
  /** Unpublished meets with no start date or one before AUTO_PUBLISH_FROM, never touched. */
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

/** Why the step never touches an unpublished meet, or null when the meet is in scope. */
export function scopeReason(meet: AdminMeet): string | null {
  if (meet.startDate === null) return "no start date";
  if (meet.startDate < AUTO_PUBLISH_FROM) return `starts before ${AUTO_PUBLISH_FROM}`;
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
 * Publishes every unpublished meet that starts on or after AUTO_PUBLISH_FROM, is parsed, has an
 * event and passes the admin Meets list's own checks. Never unpublishes and never touches a meet
 * outside the scope. It also counts the published meets in scope and changes none of them.
 * Changes only `meet.published` and the data version in D1, one batch per at most PUBLISH_BATCH
 * meets; nothing is written when no meet is ready. The admin checks copy in R2 may be refreshed,
 * but the change log rows (`results_change`) are kept for the next admin load.
 */
export async function publishReadyMeets(env: Pick<Bindings, "DB" | "RAW">): Promise<PublishReply> {
  const meets = await listAdminMeets(env.DB, env.RAW, { keepChangeLog: true });
  const unparsed = new Set(
    (
      await env.DB.prepare("SELECT slug FROM meet WHERE results_fingerprint IS NULL").all<{
        slug: string;
      }>()
    ).results.map((row) => row.slug),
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
    const outside = scopeReason(meet);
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
