import { DAILY_INGEST_ROW_BUDGET } from "../../src/ingest/budget.ts";
import { problemKind } from "../../src/ingest/problems.ts";

/** UTC days the status page lists, today first. ingest_log keeps 15 (worker/ingest.ts). */
export const STATUS_DAYS = 14;

const DAY_MS = 86_400_000;
const BOOKLET_OUTCOMES = ["inserted", "reread", "linked", "skipped"] as const;
type BookletOutcome = (typeof BOOKLET_OUTCOMES)[number];

export interface StatusDay {
  date: string;
  recorded: boolean;
  requests: number;
  firstAt: string | null;
  lastAt: string | null;
  passes: number;
  booklets: Record<BookletOutcome, number>;
  rawUploads: number;
  calendar: "replaced" | "unchanged" | "failed" | null;
  errors: number;
  rowsWritten: number;
}

export interface StatusProblemKind {
  kind: string;
  count: number;
  lines: number[];
}

export interface StatusBooklet {
  sha256: string;
  url: string;
  parserVersion: string;
  fetchedAt: string;
  meetSlug: string | null;
  meetName: string | null;
  problems: number;
  kinds: StatusProblemKind[];
}

export interface AdminStatus {
  budget: { utcDate: string; rowsWritten: number; dailyLimit: number };
  days: StatusDay[];
  calendar: {
    season: string | null;
    entries: number;
    changedAt: string | null;
    checkedAt: string | null;
    checkedOutcome: "replaced" | "unchanged" | null;
    lastFailureAt: string | null;
    lastFailureStatus: number | null;
  };
  booklets: { files: number; withProblems: number; list: StatusBooklet[] };
  hiddenByReread: Array<{
    id: string;
    displayName: string;
    meets: Array<{ slug: string; name: string }>;
  }>;
}

interface HiddenRereadRow {
  id: string;
  display_name: string;
  slug: string | null;
  name: string | null;
}

interface LogRow {
  at: string;
  kind: string;
  status: number;
  outcome: string | null;
  rows_written: number;
}

interface CalendarLogRow {
  at: string;
  status: number;
  outcome: string | null;
}

interface SeasonRow {
  season: string;
  updated_at: string;
  entries: number;
}

interface FileTotalsRow {
  files: number;
  with_problems: number | null;
}

interface ProblemFileRow {
  sha256: string;
  url: string;
  parser_version: string;
  fetched_at: string;
  problems: string;
  slug: string | null;
  name: string | null;
}

function utcDate(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function isBookletOutcome(value: string | null): value is BookletOutcome {
  return (BOOKLET_OUTCOMES as readonly (string | null)[]).includes(value);
}

/** Per UTC day, today first, what the Worker received. `rows` come oldest first. */
function summarizeDays(rows: readonly LogRow[], startAt: string | null, now: Date): StatusDay[] {
  const startDate = startAt === null ? null : startAt.slice(0, 10);
  const days: StatusDay[] = [];
  const byDate = new Map<string, StatusDay>();
  for (let i = 0; i < STATUS_DAYS; i++) {
    const date = utcDate(now.getTime() - i * DAY_MS);
    const day: StatusDay = {
      date,
      recorded: startDate === null || date >= startDate,
      requests: 0,
      firstAt: null,
      lastAt: null,
      passes: 0,
      booklets: { inserted: 0, reread: 0, linked: 0, skipped: 0 },
      rawUploads: 0,
      calendar: null,
      errors: 0,
      rowsWritten: 0,
    };
    days.push(day);
    byDate.set(date, day);
  }
  for (const row of rows) {
    const day = byDate.get(row.at.slice(0, 10));
    if (day === undefined) continue;
    const status = Number(row.status);
    const ok = status >= 200 && status < 300;
    day.requests += 1;
    if (day.firstAt === null || row.at < day.firstAt) day.firstAt = row.at;
    if (day.lastAt === null || row.at > day.lastAt) day.lastAt = row.at;
    day.rowsWritten += Number(row.rows_written);
    if (status >= 400) day.errors += 1;
    // A pass starts with a state read; the CLI's second state read of a pass is logged `reconcile`.
    if (row.kind === "state" && ok && row.outcome !== "reconcile") {
      day.passes += 1;
    } else if (row.kind === "booklet" && ok && isBookletOutcome(row.outcome)) {
      day.booklets[row.outcome] += 1;
    } else if (row.kind === "raw_put" && ok && row.outcome === "stored") {
      day.rawUploads += 1;
    } else if (row.kind === "calendar") {
      // A success that day wins; a failure shows only when no success came.
      if (ok && (row.outcome === "replaced" || row.outcome === "unchanged")) {
        day.calendar = row.outcome;
      } else if (status >= 400 && day.calendar === null) {
        day.calendar = "failed";
      }
    }
  }
  return days;
}

function parseProblems(json: string): Array<{ line: number | null; reason: string }> {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const problems: Array<{ line: number | null; reason: string }> = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const { line, reason } = item as { line?: unknown; reason?: unknown };
    if (typeof reason !== "string") continue;
    problems.push({
      line: typeof line === "number" && Number.isInteger(line) && line > 0 ? line : null,
      reason,
    });
  }
  return problems;
}

/** Problems grouped by `problemKind`, most first, each with its sorted line numbers. */
function groupProblems(
  problems: ReadonlyArray<{ line: number | null; reason: string }>,
): StatusProblemKind[] {
  const byKind = new Map<string, { count: number; lines: Set<number> }>();
  for (const { line, reason } of problems) {
    const kind = problemKind(reason);
    let group = byKind.get(kind);
    if (group === undefined) {
      group = { count: 0, lines: new Set() };
      byKind.set(kind, group);
    }
    group.count += 1;
    if (line !== null) group.lines.add(line);
  }
  return Array.from(byKind, ([kind, group]) => ({
    kind,
    count: group.count,
    lines: Array.from(group.lines).sort((a, b) => a - b),
  })).sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

export async function buildAdminStatus(d1: D1Database, now: Date): Promise<AdminStatus> {
  const windowStart = `${utcDate(now.getTime() - (STATUS_DAYS - 1) * DAY_MS)}T00:00:00.000Z`;
  const [
    logRes,
    startRes,
    seasonRes,
    checkedRes,
    failedRes,
    totalsRes,
    filesRes,
    hiddenRes,
    budgetRes,
  ] = await d1.batch([
    d1
      .prepare(
        "SELECT at, kind, status, outcome, rows_written FROM ingest_log WHERE at >= ?1 AND kind <> 'start' ORDER BY at, id",
      )
      .bind(windowStart),
    d1.prepare("SELECT min(at) AS at FROM ingest_log WHERE kind = 'start'"),
    d1.prepare(
      `SELECT s.season, s.updated_at,
              (SELECT count(*) FROM calendar_entry e WHERE e.season = s.season) AS entries
       FROM calendar_season s ORDER BY s.season DESC LIMIT 1`,
    ),
    d1.prepare(
      "SELECT at, status, outcome FROM ingest_log WHERE kind = 'calendar' AND status >= 200 AND status < 300 ORDER BY at DESC, id DESC LIMIT 1",
    ),
    d1.prepare(
      "SELECT at, status, outcome FROM ingest_log WHERE kind = 'calendar' AND status >= 400 ORDER BY at DESC, id DESC LIMIT 1",
    ),
    d1.prepare(
      "SELECT count(*) AS files, sum(json_array_length(problems) > 0) AS with_problems FROM source_file",
    ),
    d1.prepare(
      `SELECT sf.sha256, sf.url, sf.parser_version, sf.fetched_at, sf.problems, m.slug, m.name
       FROM source_file sf
       LEFT JOIN meet_source ms ON ms.source_file_id = sf.id
       LEFT JOIN meet m ON m.id = ms.meet_id
       WHERE json_array_length(sf.problems) > 0
       ORDER BY json_array_length(sf.problems) DESC, sf.fetched_at DESC, sf.sha256`,
    ),
    d1.prepare(
      `SELECT DISTINCT d.id, d.display_name, m.slug, m.name
       FROM diver d
       LEFT JOIN entry_diver ed ON ed.diver_id = d.id
       LEFT JOIN entry en ON en.id = ed.entry_id
       LEFT JOIN event e ON e.id = en.event_id
       LEFT JOIN meet m ON m.id = e.meet_id
       WHERE d.hidden_by_reread = 1 AND d.hidden = 1
       ORDER BY d.display_name, d.id, m.name`,
    ),
    d1
      .prepare("SELECT rows_written FROM ingest_write_budget WHERE utc_date = ?1")
      .bind(utcDate(now.getTime())),
  ]);

  const startAt = (startRes.results[0] as { at: string | null } | undefined)?.at ?? null;
  const days = summarizeDays(logRes.results as LogRow[], startAt, now);

  const season = seasonRes.results[0] as SeasonRow | undefined;
  const checked = checkedRes.results[0] as CalendarLogRow | undefined;
  const failed = failedRes.results[0] as CalendarLogRow | undefined;
  const failureIsNewer = failed !== undefined && (checked === undefined || failed.at > checked.at);
  const checkedOutcome =
    checked?.outcome === "replaced" || checked?.outcome === "unchanged" ? checked.outcome : null;

  const totals = totalsRes.results[0] as FileTotalsRow | undefined;
  const list = (filesRes.results as ProblemFileRow[]).map((row): StatusBooklet => {
    const problems = parseProblems(row.problems);
    return {
      sha256: row.sha256,
      url: row.url,
      parserVersion: row.parser_version,
      fetchedAt: row.fetched_at,
      meetSlug: row.slug,
      meetName: row.name,
      problems: problems.length,
      kinds: groupProblems(problems),
    };
  });

  const hiddenByReread: AdminStatus["hiddenByReread"] = [];
  for (const row of hiddenRes.results as HiddenRereadRow[]) {
    let diver = hiddenByReread[hiddenByReread.length - 1];
    if (diver === undefined || diver.id !== row.id) {
      diver = { id: row.id, displayName: row.display_name, meets: [] };
      hiddenByReread.push(diver);
    }
    if (row.slug !== null && row.name !== null)
      diver.meets.push({ slug: row.slug, name: row.name });
  }

  return {
    budget: {
      utcDate: days[0].date,
      rowsWritten: Number(
        (budgetRes.results[0] as { rows_written: number } | undefined)?.rows_written ?? 0,
      ),
      dailyLimit: DAILY_INGEST_ROW_BUDGET,
    },
    days,
    calendar: {
      season: season?.season ?? null,
      entries: Number(season?.entries ?? 0),
      changedAt: season?.updated_at ?? null,
      checkedAt: checked?.at ?? null,
      checkedOutcome,
      lastFailureAt: failureIsNewer ? failed.at : null,
      lastFailureStatus: failureIsNewer ? Number(failed.status) : null,
    },
    booklets: {
      files: Number(totals?.files ?? 0),
      withProblems: Number(totals?.with_problems ?? 0),
      list,
    },
    hiddenByReread,
  };
}
