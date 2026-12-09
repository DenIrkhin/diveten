import { type CompiledQuery, type Kysely, type RawBuilder, sql } from "kysely";
import { buildSexRefreshQuery, type Database, resultsChanged } from "./db.ts";

/** One diver merge, from a candidate or picked by hand on the Divers page. */
export interface DiverMerge {
  resolutionKey: string;
  /** NULL in the undo snapshot when the merge was picked by hand. */
  candidateId: string | null;
  mergedAt: string;
  keepDiverId: string;
  discardDiverId: string;
  /** Gates the snapshot insert; null when its join on both divers is the whole claim. */
  claim: RawBuilder<unknown> | null;
}

/**
 * Statements 1b-10 of a diver merge, shared by the candidate and the hand merge. The snapshot
 * insert runs only when `claim` holds and both divers exist; every later write runs only while
 * the snapshot row with this resolution key exists, so a merge that lost a race writes nothing.
 */
export function buildDiverMergeStatements(
  db: Kysely<Database>,
  merge: DiverMerge,
): CompiledQuery[] {
  const { resolutionKey: resKey, candidateId, mergedAt, keepDiverId, discardDiverId } = merge;
  const held = sql`EXISTS (SELECT 1 FROM diver_merge_undo WHERE resolution_key = ${resKey})`;
  const claim = merge.claim ?? sql`1`;
  return [
    // 1b. Keep what this merge removes, so /admin can undo it (written before anything moves)
    sql`INSERT INTO diver_merge_undo (candidate_id, resolution_key, merged_at, kept_id, discarded_id,
         discarded_name, discarded_sex, discarded_hidden, kept_sex, kept_hidden, alias_ids, redirected_ids)
       SELECT ${candidateId}, ${resKey}, ${mergedAt}, k.id, d.id, d.display_name, d.sex, d.hidden,
              k.sex, k.hidden,
              (SELECT json_group_array(id) FROM diver_alias WHERE diver_id = d.id),
              (SELECT json_group_array(discarded_id) FROM diver_merge WHERE kept_id = d.id)
       FROM diver k JOIN diver d ON d.id = ${discardDiverId}
       WHERE k.id = ${keepDiverId}
         AND ${claim}`.compile(db),

    // 2. Auto-close other open candidates that point between aliases of keepDiverId and discardDiverId
    sql`UPDATE merge_candidate
       SET status = 'merged', resolution_key = ${resKey}
       WHERE status = 'open'
         AND ${held}
         AND (
           ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${keepDiverId} AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${discardDiverId})
           OR ((SELECT diver_id FROM diver_alias WHERE id = alias_a) = ${discardDiverId} AND (SELECT diver_id FROM diver_alias WHERE id = alias_b) = ${keepDiverId})
         )`.compile(db),

    // 3. Move aliases from discard to keep
    sql`UPDATE diver_alias
       SET diver_id = ${keepDiverId}
       WHERE diver_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 4. Move entry_diver links from discard to keep
    sql`UPDATE entry_diver
       SET diver_id = ${keepDiverId}
       WHERE diver_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 5. Update keep diver: OR hidden flags
    sql`UPDATE diver
       SET hidden = CASE WHEN (SELECT count(*) FROM diver WHERE id IN (${keepDiverId}, ${discardDiverId}) AND hidden = 1) > 0 THEN 1 ELSE 0 END
       WHERE id = ${keepDiverId}
         AND ${held}`.compile(db),

    // 6. Refresh sex of keep diver from preserved evidence
    buildSexRefreshQuery(db, sql`SELECT id FROM diver WHERE id = ${keepDiverId} AND ${held}`),

    // 7. Earlier merges into the discarded diver now point at the kept one
    sql`UPDATE diver_merge
       SET kept_id = ${keepDiverId}
       WHERE kept_id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 8. Record the discarded id, so follows and old links reach the kept diver
    sql`INSERT INTO diver_merge (discarded_id, kept_id)
       SELECT ${discardDiverId}, ${keepDiverId}
       WHERE ${held}
       ON CONFLICT (discarded_id) DO UPDATE SET kept_id = excluded.kept_id`.compile(db),

    // 9. Delete discard diver identity
    sql`DELETE FROM diver
       WHERE id = ${discardDiverId}
         AND ${held}`.compile(db),

    // 10. The diver index and the Meets list's result checks are stale; the log names both divers
    ...resultsChanged(db, { divers: [keepDiverId, discardDiverId] }, { alsoVersion: true }),
  ];
}
