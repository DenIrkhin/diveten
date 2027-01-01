import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { appendFile, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  accessServiceTokenHeaders,
  D1_RETRY_DELAYS_MS,
  type HttpRetryOptions,
  HttpStatusError,
  NonRetriableError,
  parseJsonObject,
  requestWithRetry,
  sleepWithSignal,
} from "../ingest/http.ts";
import { type IngestSummary, notPdfOverBound } from "../ingest/index.ts";
import type { StoredRowChecks } from "../src/domain/stored-rows.ts";
import { DAILY_INGEST_ROW_BUDGET } from "../src/ingest/budget.ts";

export const PRODUCTION_API_URL = "https://diveten.com";
export const REPORTER_SCRIPT_PATH = "/Users/Shared/01dev/omp-sessions/report.ts";
export const JOB_NAME = "diveten-nightly";
export const KEYCHAIN_INGEST_TOKEN = "diveten-ingest-token";
export const KEYCHAIN_HC_URL = "diveten-hc-ingest-url";
export const KEYCHAIN_ACCESS_CLIENT_ID = "diveten-access-client-id";
export const KEYCHAIN_ACCESS_CLIENT_SECRET = "diveten-access-client-secret";

export const DEFAULT_HARD_LIMIT_MS = 120 * 60_000;
/** Time of the work budget the new-booklet pass leaves for reconciliation and the publish step. */
export const PUBLISH_RESERVE_MS = 15 * 60_000;
export const DEFAULT_CLEANUP_RESERVE_MS = 30_000;
export const DEFAULT_HEALTH_TIMEOUT_MS = 120_000;
export const DEFAULT_HEALTH_POLL_INTERVAL_MS = 5_000;
export const DEFAULT_HANDOFF_TIMEOUT_MS = 5_000;
export const MIN_START_LOCAL_HOUR = 5;
export const MAX_CLOCK_ATTEMPTS_PER_DAY = 3;
/**
 * The second run of a local day starts in these hours. It ends within `DEFAULT_HARD_LIMIT_MS`, so
 * before 00:00 UTC in Eastern time, and its crash marker never spends the next morning's rows.
 */
export const DAY_RUN_START_HOUR = 14;
export const DAY_RUN_END_HOUR = 16;
/** A daytime run's lock this old is a crashed run's: it never blocks the next morning. */
export const DAY_LOCK_STALE_MS = 6 * 60 * 60_000;

export type TriggerMode = "clock" | "manual";
export type ReportOutcome = "ok" | "update" | "failed";

export interface LocalConfig {
  apiUrl: string;
  sourcePages: string[];
  ingestToken: string;
  healthchecksUrl: string;
  reportCommand: string[];
}

export interface NightlyConfig {
  sessionId: string;
  local?: LocalConfig;
}

export interface NightlyState {
  date: string;
  attempts: number;
  lastAttemptHour: number | null;
  succeeded: boolean;
  lastRunId?: string;
  lastOutcome?: ReportOutcome;
  lastCompletedAt?: string;
  /**
   * UTC date (YYYY-MM-DD) that `rowsWrittenToday` counts for. A date after today is the marker of
   * a pass that could run past 00:00 UTC and stopped without saving its rows: today is spent.
   */
  budgetUtcDate?: string;
  /**
   * D1 rows the ingest passes used on `budgetUtcDate`, out of `DAILY_INGEST_ROW_BUDGET`. A pass running
   * or ended without a summary counts the whole budget.
   */
  rowsWrittenToday?: number;
  /** Local date the daytime run was last started. */
  dayRunDate?: string;
  /**
   * What the last run's new-booklet pass left `deferred`; absent when it printed no summary. The
   * daytime run is skipped at 0.
   */
  backlog?: number;
}

export interface LockRecord {
  daytime?: boolean;
  runId: string;
  pid: number;
  owner: "parent" | "child" | "foreground";
  startedAt: string;
  trigger: TriggerMode;
}

export interface CommandResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface StoredBookletSummary {
  sha256: string;
  problems: number;
}

export interface ParsedNightlyArgs {
  mode: "foreground" | "schedule" | "run";
  local: boolean;
  trigger: TriggerMode;
  runId?: string;
  logPath?: string;
}

export interface DetachedHandle {
  pid: number;
  terminate: () => Promise<void>;
  closeHandles: () => void;
  unref: () => void;
}

export interface NightlyDeps {
  now?: () => Date;
  homeDir?: string;
  repoDir?: string;
  scriptPath?: string;
  env?: Record<string, string | undefined>;
  hardLimitMs?: number;
  cleanupReserveMs?: number;
  healthTimeoutMs?: number;
  healthPollIntervalMs?: number;
  handoffTimeoutMs?: number;
  http?: HttpRetryOptions;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  runCommand?: (
    cmd: string,
    args: string[],
    opts: { cwd: string; env: Record<string, string | undefined>; signal?: AbortSignal },
  ) => Promise<CommandResult>;
  /**
   * Reads one Keychain item: throws `KeychainItemNotFoundError` for an absent item, any other
   * `Error` otherwise.
   */
  readKeychainSecret?: (itemName: string, signal?: AbortSignal) => Promise<string>;
  spawnDetached?: (
    args: string[],
    opts: { cwd: string; env: Record<string, string | undefined>; logPath: string },
  ) => Promise<DetachedHandle>;
  stdout?: (line: string) => void;
}

class StageError extends Error {
  readonly stage: string;

  constructor(stage: string, message: string) {
    super(message);
    this.name = "StageError";
    this.stage = stage;
  }
}

export function normalizeTrigger(raw: string | undefined): TriggerMode {
  return raw === "manual" ? "manual" : "clock";
}

export function parseNightlyArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): ParsedNightlyArgs {
  let mode: "foreground" | "schedule" | "run" = "foreground";
  let sawSchedule = false;
  let sawRun = false;
  let local = false;
  let runId: string | undefined;
  let triggerArg: string | undefined;
  let logPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--schedule") {
      sawSchedule = true;
      mode = "schedule";
    } else if (arg === "--run") {
      sawRun = true;
      mode = "run";
    } else if (arg === "--local") {
      local = true;
    } else if (arg === "--run-id") {
      if (i + 1 >= argv.length) throw new Error("--run-id requires a value");
      runId = argv[++i];
    } else if (arg === "--trigger") {
      if (i + 1 >= argv.length) throw new Error("--trigger requires a value");
      triggerArg = argv[++i];
    } else if (arg === "--log") {
      if (i + 1 >= argv.length) throw new Error("--log requires a value");
      logPath = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (sawSchedule && sawRun) {
    throw new Error("--schedule and --run cannot be combined");
  }

  if (mode === "run") {
    if (!runId || !logPath) {
      throw new Error("--run requires --run-id and --log");
    }
    return {
      mode,
      local,
      trigger: normalizeTrigger(triggerArg ?? env.CHAT_SCHEDULE_TRIGGER),
      runId,
      logPath,
    };
  }

  if (runId !== undefined || triggerArg !== undefined || logPath !== undefined) {
    throw new Error("--run-id, --trigger, and --log are internal to --run");
  }

  return {
    mode,
    local,
    trigger: normalizeTrigger(env.CHAT_SCHEDULE_TRIGGER),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertLoopbackHttpUrl(raw: unknown, fieldName: string): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error(`local.${fieldName} must be a non-empty URL string`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`local.${fieldName} must be a valid URL`);
  }
  if (
    parsed.protocol !== "http:" ||
    (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost")
  ) {
    throw new Error(
      `local.${fieldName} must use HTTP on 127.0.0.1 or localhost (got ${parsed.protocol}//${parsed.hostname})`,
    );
  }
  return parsed.href;
}

export async function loadNightlyConfig(
  configPath: string,
  localMode: boolean,
): Promise<NightlyConfig> {
  let rawText: string;
  try {
    rawText = await readFile(configPath, "utf8");
  } catch (err) {
    const code = isPlainObject(err) ? err.code : undefined;
    if (code === "ENOENT") {
      throw new Error(`Missing nightly config file at ${configPath}`);
    }
    throw new Error(
      `Cannot read nightly config file at ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(`Invalid JSON in nightly config file ${configPath}`);
  }

  if (!isPlainObject(parsed)) {
    throw new Error("Nightly config must be a JSON object");
  }

  const sessionId = parsed.sessionId;
  if (typeof sessionId !== "string" || sessionId.trim() === "" || /[\r\n\0\s]/.test(sessionId)) {
    throw new Error("Nightly config requires a valid non-empty sessionId");
  }

  if (!localMode) {
    if ("local" in parsed && parsed.local !== undefined) {
      throw new Error("Refusing config with local settings without --local");
    }
    for (const key of Object.keys(parsed)) {
      if (key !== "sessionId") {
        throw new Error(`Unexpected key in production config: ${key}`);
      }
    }
    return { sessionId };
  }

  if (!isPlainObject(parsed.local)) {
    throw new Error("--local mode requires a local object in config.json");
  }

  const rawLocal = parsed.local;
  const apiUrl = assertLoopbackHttpUrl(rawLocal.apiUrl, "apiUrl");
  const healthchecksUrl = assertLoopbackHttpUrl(rawLocal.healthchecksUrl, "healthchecksUrl");

  if (!Array.isArray(rawLocal.sourcePages) || rawLocal.sourcePages.length === 0) {
    throw new Error("local.sourcePages must be a non-empty array of loopback HTTP URLs");
  }
  const sourcePages = rawLocal.sourcePages.map((entry, idx) =>
    assertLoopbackHttpUrl(entry, `sourcePages[${idx}]`),
  );

  if (typeof rawLocal.ingestToken !== "string" || rawLocal.ingestToken.trim() === "") {
    throw new Error("local.ingestToken must be a non-empty string");
  }

  if (
    !Array.isArray(rawLocal.reportCommand) ||
    rawLocal.reportCommand.length === 0 ||
    !rawLocal.reportCommand.every((part) => typeof part === "string" && part.length > 0)
  ) {
    throw new Error("local.reportCommand must be a non-empty array of strings");
  }

  return {
    sessionId,
    local: {
      apiUrl,
      sourcePages,
      ingestToken: rawLocal.ingestToken,
      healthchecksUrl,
      reportCommand: [...rawLocal.reportCommand],
    },
  };
}

export function getLocalCalendarInfo(date: Date): { date: string; hour: number } {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return {
    date: `${year}-${month}-${day}`,
    hour: date.getHours(),
  };
}

export async function loadNightlyState(
  statePath: string,
  now: Date = new Date(),
): Promise<NightlyState | null> {
  let rawText: string;
  try {
    rawText = await readFile(statePath, "utf8");
  } catch (err) {
    if (isPlainObject(err) && err.code === "ENOENT") {
      return null;
    }
    throw err;
  }
  const parsed: unknown = JSON.parse(rawText);
  if (!isPlainObject(parsed)) {
    throw new Error("Corrupt nightly state.json: expected JSON object");
  }
  if (
    typeof parsed.date !== "string" ||
    typeof parsed.attempts !== "number" ||
    !Number.isInteger(parsed.attempts) ||
    parsed.attempts < 0 ||
    (parsed.lastAttemptHour !== null &&
      (typeof parsed.lastAttemptHour !== "number" || !Number.isInteger(parsed.lastAttemptHour))) ||
    typeof parsed.succeeded !== "boolean"
  ) {
    throw new Error("Corrupt nightly state.json: invalid fields");
  }
  const rowsWrittenToday =
    typeof parsed.rowsWrittenToday === "number" &&
    Number.isInteger(parsed.rowsWrittenToday) &&
    parsed.rowsWrittenToday >= 0
      ? parsed.rowsWrittenToday
      : undefined;
  let budgetUtcDate = typeof parsed.budgetUtcDate === "string" ? parsed.budgetUtcDate : undefined;
  // The only place the old runner's `rereadUtcDate` is still read: that runner may have re-read up
  // to 88,221 rows on that UTC day, so a state saved by it today counts the whole day as spent.
  const legacyRereadToday =
    budgetUtcDate === undefined && parsed.rereadUtcDate === now.toISOString().slice(0, 10);
  if (legacyRereadToday) budgetUtcDate = parsed.rereadUtcDate as string;
  return {
    date: parsed.date,
    attempts: parsed.attempts,
    lastAttemptHour: parsed.lastAttemptHour,
    succeeded: parsed.succeeded,
    lastRunId: typeof parsed.lastRunId === "string" ? parsed.lastRunId : undefined,
    lastOutcome:
      parsed.lastOutcome === "ok" ||
      parsed.lastOutcome === "update" ||
      parsed.lastOutcome === "failed"
        ? parsed.lastOutcome
        : undefined,
    lastCompletedAt:
      typeof parsed.lastCompletedAt === "string" ? parsed.lastCompletedAt : undefined,
    budgetUtcDate,
    rowsWrittenToday: legacyRereadToday ? DAILY_INGEST_ROW_BUDGET : rowsWrittenToday,
    dayRunDate: typeof parsed.dayRunDate === "string" ? parsed.dayRunDate : undefined,
    backlog: typeof parsed.backlog === "number" ? parsed.backlog : undefined,
  };
}

export function evaluateEligibility(
  state: NightlyState | null,
  now: Date,
  trigger: TriggerMode,
):
  | {
      eligible: true;
      daytime: boolean;
      normalizedState: NightlyState;
      localDate: string;
      localHour: number;
    }
  | { eligible: false; reason: string } {
  const { date: localDate, hour: localHour } = getLocalCalendarInfo(now);
  const normalizedState: NightlyState =
    state && state.date === localDate
      ? state
      : {
          date: localDate,
          attempts: 0,
          lastAttemptHour: null,
          succeeded: false,
          // The row budget follows the UTC day, so it survives the local-day reset.
          ...(state?.budgetUtcDate !== undefined && state.rowsWrittenToday !== undefined
            ? { budgetUtcDate: state.budgetUtcDate, rowsWrittenToday: state.rowsWrittenToday }
            : {}),
        };

  const eligible = {
    eligible: true,
    daytime: false,
    normalizedState,
    localDate,
    localHour,
  } as const;
  if (trigger === "manual") return eligible;

  if (localHour < MIN_START_LOCAL_HOUR) {
    return { eligible: false, reason: "before 05:00 local time" };
  }
  // Once the morning is over, one more run of the day loads what the row budget still holds.
  const morningOver =
    normalizedState.succeeded || normalizedState.attempts >= MAX_CLOCK_ATTEMPTS_PER_DAY;
  if (
    morningOver &&
    localHour >= DAY_RUN_START_HOUR &&
    localHour < DAY_RUN_END_HOUR &&
    normalizedState.dayRunDate !== localDate
  ) {
    if (normalizedState.backlog === 0) return { eligible: false, reason: "nothing left to load" };
    return { ...eligible, daytime: true };
  }
  if (normalizedState.succeeded) {
    return { eligible: false, reason: "already succeeded today" };
  }
  if (normalizedState.attempts >= MAX_CLOCK_ATTEMPTS_PER_DAY) {
    return { eligible: false, reason: "daily attempt limit reached" };
  }
  if (normalizedState.lastAttemptHour === localHour) {
    return { eligible: false, reason: "already attempted this hour" };
  }

  return eligible;
}

export async function writeJsonAtomic(
  targetPath: string,
  value: unknown,
  mode = 0o600,
): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  try {
    await writeFile(tmpPath, serialized, { encoding: "utf8", mode });
    await rename(tmpPath, targetPath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function parseLockRecord(rawText: string): LockRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (
    !isPlainObject(parsed) ||
    typeof parsed.runId !== "string" ||
    typeof parsed.pid !== "number" ||
    (parsed.owner !== "parent" && parsed.owner !== "child" && parsed.owner !== "foreground") ||
    typeof parsed.startedAt !== "string" ||
    (parsed.trigger !== "clock" && parsed.trigger !== "manual")
  ) {
    return null;
  }
  return {
    runId: parsed.runId,
    pid: parsed.pid,
    owner: parsed.owner,
    startedAt: parsed.startedAt,
    trigger: parsed.trigger,
    daytime: parsed.daytime === true,
  };
}

async function readLockRecord(lockPath: string): Promise<LockRecord | null> {
  let rawText: string;
  try {
    rawText = await readFile(lockPath, "utf8");
  } catch (err) {
    if (isPlainObject(err) && err.code === "ENOENT") {
      return null;
    }
    throw err;
  }
  return parseLockRecord(rawText);
}

async function claimLockExclusive(lockPath: string, record: LockRecord): Promise<boolean> {
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  try {
    const handle = await open(lockPath, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`, "utf8");
    } finally {
      await handle.close();
    }
    return true;
  } catch (err) {
    if (isPlainObject(err) && err.code === "EEXIST") {
      return false;
    }
    throw err;
  }
}

/** Removes the lock a crashed daytime run left; any other lock stays. */
async function removeStaleDayLock(lockPath: string, now: Date): Promise<boolean> {
  const current = await readLockRecord(lockPath);
  if (!current?.daytime || now.getTime() - Date.parse(current.startedAt) < DAY_LOCK_STALE_MS) {
    return false;
  }
  await unlink(lockPath);
  return true;
}

async function handoffLockRecord(
  lockPath: string,
  expectedRunId: string,
  expectedParentPid: number,
  childRecord: LockRecord,
): Promise<void> {
  const current = await readLockRecord(lockPath);
  if (!current || current.runId !== expectedRunId || current.pid !== expectedParentPid) {
    throw new Error("Lost lock ownership before handoff");
  }
  await writeJsonAtomic(lockPath, childRecord, 0o600);
}

function releaseLockIfOwned(lockPath: string, runId: string, pid: number): void {
  try {
    let rawText: string;
    try {
      rawText = readFileSync(lockPath, "utf8");
    } catch (err) {
      if (isPlainObject(err) && err.code === "ENOENT") {
        return;
      }
      return;
    }
    const current = parseLockRecord(rawText);
    if (current && current.runId === runId && current.pid === pid) {
      unlinkSync(lockPath);
    }
  } catch (err) {
    if (isPlainObject(err) && err.code === "ENOENT") {
      return;
    }
    // Never delete an unowned or unreadable lock on failure
  }
}

async function waitForLockOwnership(
  lockPath: string,
  runId: string,
  pid: number,
  timeoutMs: number,
  sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let waitedMs = 0;
  while (Date.now() <= deadline && waitedMs <= timeoutMs) {
    const current = await readLockRecord(lockPath).catch(() => null);
    if (!current || current.runId !== runId) {
      return false;
    }
    if (current.pid === pid) {
      return true;
    }
    await sleepFn(15);
    waitedMs += 15;
  }
  return false;
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const rawSecret of secrets) {
    const secret = rawSecret.trim();
    if (!secret) continue;
    result = result.replaceAll(secret, "[REDACTED]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      result = result.replaceAll(encoded, "[REDACTED]");
    }
  }
  return result;
}

export function parsePopplerVersion(output: string): { majorMinor: string; full: string } | null {
  const match = output.match(/pdftotext\s+version\s+(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!match) return null;
  const full =
    match[3] !== undefined ? `${match[1]}.${match[2]}.${match[3]}` : `${match[1]}.${match[2]}`;
  return {
    majorMinor: `${match[1]}.${match[2]}`,
    full,
  };
}

export function parseIngestStdout(stdout: string): {
  summary: IngestSummary | null;
  booklets: StoredBookletSummary[];
} {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const booklets: StoredBookletSummary[] = [];
  for (const line of lines) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        isPlainObject(parsed) &&
        parsed.kind === "booklet" &&
        isBookletHash(parsed.sha256) &&
        isCount(parsed.problems)
      ) {
        booklets.push({ sha256: parsed.sha256, problems: parsed.problems });
      }
    } catch {
      // Ignore non-JSON lines when scanning booklet records
    }
  }

  if (lines.length === 0) {
    return { summary: null, booklets };
  }

  const lastLine = lines[lines.length - 1];
  try {
    const parsed: unknown = JSON.parse(lastLine);
    if (!isPlainObject(parsed)) {
      return { summary: null, booklets };
    }
    const keys = [
      "ingested",
      "skipped",
      "unsupported",
      "deferred",
      "failed",
      "candidatesInserted",
      "rowsWritten",
    ] as const;
    for (const key of keys) {
      const val = parsed[key];
      if (!isCount(val)) {
        return { summary: null, booklets };
      }
    }
    const workerBudgetRefused = parsed.workerBudgetRefused ?? false;
    const workerDeferredBooklets = parsed.workerDeferredBooklets ?? 0;
    const notPdf = parsed.notPdf ?? 0;
    if (
      typeof workerBudgetRefused !== "boolean" ||
      !isCount(workerDeferredBooklets) ||
      !isCount(notPdf)
    ) {
      return { summary: null, booklets };
    }
    return {
      summary: {
        ingested: parsed.ingested as number,
        skipped: parsed.skipped as number,
        unsupported: parsed.unsupported as number,
        deferred: parsed.deferred as number,
        failed: parsed.failed as number,
        notPdf,
        candidatesInserted: parsed.candidatesInserted as number,
        rowsWritten: parsed.rowsWritten as number,
        workerBudgetRefused,
        workerDeferredBooklets,
      },
      booklets,
    };
  } catch {
    return { summary: null, booklets };
  }
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Booklet hashes one report names; valid records past this many are counted as `; <n> more`. */
const MAX_REPORTED_BOOKLETS = 32;

/** The stages a report may name; any other stage is reported as `runner`. */
const REPORT_STAGES: Record<string, true> = {
  secrets: true,
  "git-status": true,
  "git-fetch": true,
  "git-checkout": true,
  install: true,
  poppler: true,
  health: true,
  "healthchecks-start": true,
  "healthchecks-success": true,
  "healthchecks-fail": true,
  reread: true,
  ingest: true,
  publish: true,
  state: true,
  signal: true,
  deadline: true,
  cleanup: true,
  runner: true,
};

/** The stage a chat report or the foreground failure line names. */
export function reportStage(stage: string | undefined): string {
  return stage !== undefined && Object.hasOwn(REPORT_STAGES, stage) ? stage : "runner";
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isBookletHash(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

/** A pass summary whose counts are all nonnegative safe integers, else null. */
function validSummary(summary: IngestSummary | null | undefined): IngestSummary | null {
  if (!summary) return null;
  const counts = [
    summary.ingested,
    summary.skipped,
    summary.unsupported,
    summary.deferred,
    summary.failed,
    summary.notPdf ?? 0,
    summary.candidatesInserted,
    summary.rowsWritten,
    summary.workerDeferredBooklets ?? 0,
  ];
  return counts.every(isCount) ? summary : null;
}

/** A pass fails the run when a booklet failed or more than 10% of its booklets were not a PDF. */
function passFailed(summary: IngestSummary): boolean {
  return summary.failed > 0 || notPdfOverBound(summary);
}

export function formatSummaryCounts(summary: IngestSummary): string {
  const notPdf = summary.notPdf ?? 0;
  const notPdfPart = notPdf > 0 ? ` ${notPdf} not a PDF;` : "";
  return `${summary.ingested} stored; ${summary.skipped} skipped; ${summary.unsupported} unsupported;${notPdfPart} ${summary.deferred} deferred; ${summary.failed} failed; ${summary.candidatesInserted} candidate pairs added`;
}

/**
 * Re-read pass counts: booklets re-read, booklets still on an older parser version (deferred to a
 * later UTC day plus failed re-reads, which keep their old version), and failures. An unsafe sum
 * is left out, never rounded.
 */
export function formatRereadCounts(reread: IngestSummary): string {
  const failedPart = reread.failed > 0 ? `, ${reread.failed} failed` : "";
  const outdated = reread.deferred + reread.failed;
  const outdatedPart = Number.isSafeInteger(outdated) ? `, ${outdated} still outdated` : "";
  return `re-read ${reread.ingested}${outdatedPart}${failedPart}`;
}

/** The reply of `POST /api/ingest/publish`: what the publish step did. */
export interface PublishSummary {
  published: number;
  publishedMeets: { slug: string; name: string }[];
  held: number;
  outOfScope: number;
  /** Published meets in the fall 2026 scope the step left as they are. */
  alreadyPublished: number;
  /** Meets left alone per reason; the counts add up to `outOfScope`. */
  outOfScopeReasons: Record<string, number>;
  reasons: Record<string, number>;
  heldMeets: { slug: string; name: string; reasons: string[] }[];
  /** Counts over stored rows; null when the reply carries none, so they stay unverified. */
  storedRows: StoredRowChecks | null;
}

function isStoredRowChecks(value: unknown): value is StoredRowChecks {
  if (typeof value !== "object" || value === null) return false;
  const { ownerHidden, hiddenPublic, splitRecords, splitSexMismatch } = value as Record<
    string,
    unknown
  >;
  return [ownerHidden, hiddenPublic, splitRecords, splitSexMismatch].every(isCount);
}

/** The log line for the stored-row counts, saying what each one covers. */
export function formatStoredRows(checks: StoredRowChecks | null): string {
  if (checks === null) return "Stored rows: unverified, the publish reply carried no counts";
  return `Stored rows: ${checks.hiddenPublic} public of ${checks.ownerHidden} meets a person unpublished; ${checks.splitSexMismatch} with a stored sex unlike their results of ${checks.splitRecords} province-split records`;
}

/** Reasons a report names before it says `+<k> more`. */
const MAX_REPORTED_REASONS = 5;

/** The top five reasons by count, then name, each `name count`, then `+<k> more`; empty for none. */
function formatTopReasons(reasons: Record<string, number>): string {
  const ranked = Object.entries(reasons).sort(
    ([nameA, countA], [nameB, countB]) => countB - countA || (nameA < nameB ? -1 : 1),
  );
  const parts = ranked.slice(0, MAX_REPORTED_REASONS).map(([name, count]) => `${name} ${count}`);
  const more = ranked.length - parts.length;
  if (more > 0) parts.push(`+${more} more`);
  return parts.join(", ");
}

/**
 * `<n> published, <m> held (<reasons>)`: the top five reasons by count, then name, each `name
 * count`, then `+<k> more`; no parenthesis when nothing is held. When some fall 2026 meets were
 * already published, `; <k> fall 2026 meet(s) already published` follows.
 */
export function formatPublishCounts(publish: PublishSummary): string {
  const head = `${publish.published} published, ${publish.held} held`;
  const text = formatTopReasons(publish.reasons);
  const already =
    publish.alreadyPublished > 0
      ? `; ${publish.alreadyPublished} fall 2026 ${publish.alreadyPublished === 1 ? "meet" : "meets"} already published`
      : "";
  if (publish.held === 0 || text === "") return head + already;
  return `${head} (${text})${already}`;
}

/**
 * `<n> left alone (<reasons>)` for the meets the step never touches (before the start date, with
 * none, read from the results database or a second copy), ranked like the held reasons; null when
 * no meet is left alone.
 */
export function formatLeftAlone(publish: PublishSummary): string | null {
  if (publish.outOfScope === 0) return null;
  const head = `${publish.outOfScope} left alone`;
  const text = formatTopReasons(publish.outOfScopeReasons);
  return text === "" ? head : `${head} (${text})`;
}

export function formatReportOutcomeAndSummary(input: {
  summary: IngestSummary | null;
  booklets: readonly StoredBookletSummary[];
  /** Summary of the re-read pass; null or absent when the pass did not run or printed none. */
  reread?: IngestSummary | null;
  /** Reply of the publish step; null or absent when it did not run or failed. */
  publish?: PublishSummary | null;
  /** D1 rows counted for the UTC day after this run's passes; null or absent when unknown. */
  rowsWrittenToday?: number | null;
  /** Only the stage is read: an error message never reaches a report. */
  stageError?: { stage?: string };
}): { outcome: ReportOutcome; summaryText: string } {
  const { stageError } = input;
  const summary = validSummary(input.summary);
  const reread = validSummary(input.reread);
  const rowsWrittenToday = isCount(input.rowsWrittenToday) ? input.rowsWrittenToday : null;
  const validBooklets = input.booklets.filter(
    (b) => isBookletHash(b.sha256) && isCount(b.problems),
  );
  const bookletParts = validBooklets
    .slice(0, MAX_REPORTED_BOOKLETS)
    .map((b) => `${b.sha256} (${b.problems} ${b.problems === 1 ? "problem" : "problems"})`);
  const moreBooklets = validBooklets.length - bookletParts.length;
  const bookletsSuffix =
    bookletParts.length > 0
      ? ` New booklets: ${bookletParts.join(", ")}${moreBooklets > 0 ? `; ${moreBooklets} more` : ""}.`
      : "";
  const workerRefused =
    summary?.workerBudgetRefused === true || reread?.workerBudgetRefused === true;
  const workerDeferred =
    (summary?.workerDeferredBooklets ?? 0) + (reread?.workerDeferredBooklets ?? 0);
  const workerDeferredPart = Number.isSafeInteger(workerDeferred)
    ? `; ${workerDeferred} booklets deferred`
    : "";
  const counts = [
    summary ? formatSummaryCounts(summary) : null,
    reread ? formatRereadCounts(reread) : null,
    input.publish ? formatPublishCounts(input.publish) : null,
    input.publish ? formatLeftAlone(input.publish) : null,
    rowsWrittenToday === null
      ? null
      : `${rowsWrittenToday.toLocaleString("en-US")} rows written today of ${DAILY_INGEST_ROW_BUDGET.toLocaleString("en-US")}`,
    workerRefused ? `Worker daily write limit reached${workerDeferredPart}` : null,
  ]
    .filter((part) => part !== null)
    .join("; ");

  if (stageError) {
    const countsSuffix = counts.length > 0 ? ` ${counts}.` : "";
    return {
      outcome: "failed",
      summaryText: `Nightly failed at ${reportStage(stageError.stage)}. See run log.${countsSuffix}${bookletsSuffix}`,
    };
  }

  if (!summary) {
    return {
      outcome: "failed",
      summaryText: `Nightly failed at ingest: missing or malformed final summary.${bookletsSuffix}`,
    };
  }

  if (passFailed(summary) || (reread !== null && passFailed(reread))) {
    return {
      outcome: "failed",
      summaryText: `Nightly failed: ${counts}.${bookletsSuffix}`,
    };
  }

  const outcome: ReportOutcome =
    summary.ingested > 0 ||
    summary.deferred > 0 ||
    (reread !== null && reread.ingested > 0) ||
    (input.publish?.published ?? 0) > 0 ||
    workerRefused
      ? "update"
      : "ok";
  return {
    outcome,
    summaryText: `${counts}.${bookletsSuffix}`,
  };
}

function killProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Process already exited
    }
  }
}

export async function runProcessGroup(
  cmd: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; signal?: AbortSignal },
): Promise<CommandResult> {
  const { promise, resolve } = Promise.withResolvers<CommandResult>();

  if (opts.signal?.aborted) {
    return {
      exitCode: null,
      signal: "SIGTERM",
      stdout: "",
      stderr: "Aborted before spawn",
      timedOut: true,
    };
  }

  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let aborted = false;

  child.stdout?.on("data", (chunk: Buffer | string) => {
    stdoutChunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    stderrChunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  });

  const onAbort = () => {
    aborted = true;
    const pid = child.pid;
    if (pid !== undefined) {
      killProcessGroup(pid, "SIGTERM");
      killProcessGroup(pid, "SIGKILL");
    }
  };

  if (opts.signal?.aborted) {
    onAbort();
  } else {
    opts.signal?.addEventListener("abort", onAbort, { once: true });
  }

  let settled = false;
  const finish = (exitCode: number | null, signal: NodeJS.Signals | null, errText?: string) => {
    if (settled) return;
    settled = true;
    opts.signal?.removeEventListener("abort", onAbort);
    const stdout = Buffer.concat(stdoutChunks).toString("utf8");
    const stderr = errText
      ? `${Buffer.concat(stderrChunks).toString("utf8")}${errText}`
      : Buffer.concat(stderrChunks).toString("utf8");
    resolve({
      exitCode,
      signal,
      stdout,
      stderr,
      timedOut: aborted,
    });
  };

  child.once("error", (err) => {
    finish(null, null, err instanceof Error ? err.message : String(err));
  });
  child.once("close", (code, sig) => {
    finish(code, sig);
  });

  return promise;
}

async function defaultSpawnDetached(
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; logPath: string },
): Promise<DetachedHandle> {
  await mkdir(dirname(opts.logPath), { recursive: true, mode: 0o700 });
  const logFd = openSync(opts.logPath, "a", 0o600);
  let fdOpen = true;
  const closeHandles = () => {
    if (!fdOpen) return;
    fdOpen = false;
    closeSync(logFd);
  };

  try {
    const child = spawn(process.execPath, args, {
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });

    const spawned = Promise.withResolvers<void>();
    const onSpawn = () => {
      child.off("error", onError);
      spawned.resolve();
    };
    const onError = (err: Error) => {
      child.off("spawn", onSpawn);
      spawned.reject(err);
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);

    await spawned.promise;
    const pid = child.pid;
    if (pid === undefined) {
      throw new Error("Detached runner failed to produce a child PID");
    }

    return {
      pid,
      closeHandles,
      unref: () => {
        child.unref();
      },
      terminate: async () => {
        killProcessGroup(pid, "SIGKILL");
      },
    };
  } catch (err) {
    closeHandles();
    throw err;
  }
}

/** The Keychain item does not exist (`security` exit 44). */
export class KeychainItemNotFoundError extends Error {
  constructor(itemName: string) {
    super(
      `Missing Keychain item "${itemName}". Repair with: security add-generic-password -a "$USER" -s ${itemName} -w`,
    );
    this.name = "KeychainItemNotFoundError";
  }
}

async function defaultReadKeychainSecret(
  itemName: string,
  runCommandFn: NonNullable<NightlyDeps["runCommand"]>,
  repoDir: string,
  env: Record<string, string | undefined>,
  signal?: AbortSignal,
): Promise<string> {
  const res = await runCommandFn("security", ["find-generic-password", "-s", itemName, "-w"], {
    cwd: repoDir,
    env,
    signal,
  });
  // `security` exits 44 when no item has that name.
  if (res.exitCode === 44) {
    throw new KeychainItemNotFoundError(itemName);
  }
  const value = res.stdout.replace(/\r?\n$/, "");
  if (res.exitCode !== 0 || value.length === 0) {
    throw new Error(
      `Missing Keychain item "${itemName}". Repair with: security add-generic-password -a "$USER" -s ${itemName} -w`,
    );
  }
  return value;
}

/** One Keychain item, or null when it does not exist; any other failure is rethrown. */
async function readOptionalKeychainItem(
  readKeychainFn: (itemName: string, signal?: AbortSignal) => Promise<string>,
  itemName: string,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    return await readKeychainFn(itemName, signal);
  } catch (err) {
    if (err instanceof KeychainItemNotFoundError) return null;
    throw err;
  }
}

/**
 * The Cloudflare Access service token from the two Keychain items: both present, the pair; both
 * absent, null; only one present, an error naming the missing item (never a value).
 */
async function readAccessServiceToken(
  readKeychainFn: (itemName: string, signal?: AbortSignal) => Promise<string>,
  signal: AbortSignal,
): Promise<{ clientId: string; clientSecret: string } | null> {
  const clientId = await readOptionalKeychainItem(
    readKeychainFn,
    KEYCHAIN_ACCESS_CLIENT_ID,
    signal,
  );
  const clientSecret = await readOptionalKeychainItem(
    readKeychainFn,
    KEYCHAIN_ACCESS_CLIENT_SECRET,
    signal,
  );
  if (clientId === null && clientSecret === null) return null;
  if (clientId === null || clientSecret === null) {
    const [missing, present] =
      clientId === null
        ? [KEYCHAIN_ACCESS_CLIENT_ID, KEYCHAIN_ACCESS_CLIENT_SECRET]
        : [KEYCHAIN_ACCESS_CLIENT_SECRET, KEYCHAIN_ACCESS_CLIENT_ID];
    throw new Error(
      `Keychain item "${missing}" is missing while "${present}" is set. Store both or neither.`,
    );
  }
  return { clientId, clientSecret };
}

function formatUtcTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function formatSingleLine(line: string): string {
  return line.replace(/[\r\n]+/g, " ").trim();
}

/** The only runner variables an ingest or Poppler child inherits. */
const INGEST_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL"] as const;

function buildIngestEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const fresh: Record<string, string | undefined> = {};
  for (const key of INGEST_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) fresh[key] = value;
  }
  return fresh;
}

function buildSafeBaseEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const clean: Record<string, string | undefined> = { ...env };
  delete clean.INGEST_TOKEN;
  delete clean.INGEST_API_URL;
  delete clean.CLOUDFLARE_API_TOKEN;
  delete clean.CLOUDFLARE_ACCOUNT_ID;
  delete clean.HC_URL;
  delete clean.CF_ACCESS_CLIENT_ID;
  delete clean.CF_ACCESS_CLIENT_SECRET;
  return clean;
}

async function waitForWorkerHealth(
  apiUrl: string,
  healthTimeoutMs: number,
  pollIntervalMs: number,
  sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>,
  httpOpts: HttpRetryOptions,
  signal: AbortSignal,
  logLine: (line: string) => Promise<void>,
  access: { headers: Record<string, string>; refusalHint: boolean },
): Promise<void> {
  const healthUrl = new URL("/api/health", apiUrl).href;
  const deadline = Date.now() + healthTimeoutMs;
  let simulatedElapsedMs = 0;
  let lastInfo = "no response";

  while (Date.now() <= deadline && simulatedElapsedMs <= healthTimeoutMs) {
    if (signal.aborted) {
      throw new StageError("health", "Aborted while waiting for Worker health");
    }

    const remaining = Math.max(1, deadline - Date.now());
    const requestTimeout = Math.min(10_000, remaining);

    try {
      const ok = await requestWithRetry(
        healthUrl,
        { method: "GET", redirect: "error", headers: access.headers },
        async (res) => {
          await res.body?.cancel().catch(() => {});
          return res.status === 200;
        },
        {
          ...httpOpts,
          signal,
          timeoutMs: requestTimeout,
          retryDelaysMs: [],
          safeUrl: healthUrl,
          accessProtected: access.refusalHint,
        },
      );
      if (ok) {
        await logLine(`Worker health OK (200) at ${healthUrl}`);
        return;
      }
      lastInfo = "non-200 status";
    } catch (err) {
      if (signal.aborted) {
        throw new StageError("health", "Timed out or aborted waiting for Worker health");
      }
      if (err instanceof HttpStatusError) {
        lastInfo = `HTTP ${err.status}`;
      } else {
        lastInfo = err instanceof Error ? err.message : String(err);
      }
    }

    await logLine(`Waiting for ${healthUrl} (${lastInfo})...`);
    const sleepMs = Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()));
    if (sleepMs <= 0) break;
    await sleepFn(sleepMs, signal);
    simulatedElapsedMs += sleepMs;
  }
  throw new StageError(
    "health",
    `Worker health check failed within ${Math.round(healthTimeoutMs / 1000)}s (${lastInfo})`,
  );
}

/**
 * Asks the Worker to publish every ready meet (`POST /api/ingest/publish`) and returns its reply.
 * The step is idempotent, so a failed call is retried. A reply that is not a JSON object with the
 * expected counts is rejected without a retry.
 */
export async function publishReadyMeets(
  apiUrl: string,
  token: string,
  headers: Record<string, string>,
  httpOpts: HttpRetryOptions,
  signal: AbortSignal,
): Promise<PublishSummary> {
  const url = new URL("/api/ingest/publish", apiUrl).href;
  return await requestWithRetry(
    url,
    {
      method: "POST",
      redirect: "error",
      headers: { ...headers, authorization: `Bearer ${token}` },
      // One name for every retry: the Worker then reports what any of the calls published.
      body: JSON.stringify({ run: crypto.randomUUID() }),
    },
    async (res) => {
      const body = parseJsonObject(await res.text(), "Publish response");
      const {
        published,
        held,
        outOfScope,
        alreadyPublished,
        outOfScopeReasons,
        reasons,
        heldMeets,
        publishedMeets = [],
      } = body;
      if (!isCount(published) || !isCount(held) || !isCount(outOfScope)) {
        throw new NonRetriableError("Publish response: counts must be non-negative integers");
      }
      // A reply without the count comes from a Worker that does not send it yet.
      const already = alreadyPublished === undefined ? 0 : alreadyPublished;
      if (!isCount(already)) {
        throw new NonRetriableError(
          "Publish response: alreadyPublished must be a non-negative integer",
        );
      }
      if (
        typeof reasons !== "object" ||
        reasons === null ||
        Array.isArray(reasons) ||
        !Object.values(reasons).every(isCount)
      ) {
        throw new NonRetriableError("Publish response: reasons must map names to counts");
      }
      if (
        typeof outOfScopeReasons !== "object" ||
        outOfScopeReasons === null ||
        Array.isArray(outOfScopeReasons) ||
        !Object.values(outOfScopeReasons).every(isCount)
      ) {
        throw new NonRetriableError("Publish response: outOfScopeReasons must map names to counts");
      }
      if (
        !Array.isArray(heldMeets) ||
        !heldMeets.every(
          (meet) =>
            typeof meet === "object" &&
            meet !== null &&
            typeof meet.slug === "string" &&
            typeof meet.name === "string" &&
            Array.isArray(meet.reasons) &&
            meet.reasons.every((reason: unknown) => typeof reason === "string"),
        )
      ) {
        throw new NonRetriableError("Publish response: heldMeets is malformed");
      }
      if (
        !Array.isArray(publishedMeets) ||
        !publishedMeets.every(
          (meet) =>
            typeof meet === "object" &&
            meet !== null &&
            typeof meet.slug === "string" &&
            typeof meet.name === "string",
        )
      ) {
        throw new NonRetriableError("Publish response: publishedMeets is malformed");
      }
      return {
        published,
        publishedMeets,
        held,
        outOfScope,
        alreadyPublished: already,
        outOfScopeReasons,
        reasons,
        heldMeets,
        storedRows: isStoredRowChecks(body.storedRows) ? body.storedRows : null,
      } as PublishSummary;
    },
    {
      retryDelaysMs: D1_RETRY_DELAYS_MS,
      ...httpOpts,
      signal,
      timeoutMs: Math.min(httpOpts.timeoutMs ?? 120_000, 120_000),
      reportRefusal: true,
    },
  );
}

async function pingHealthchecks(
  hcUrl: string,
  suffix: "" | "/start" | "/fail",
  httpOpts: HttpRetryOptions,
  signal: AbortSignal,
): Promise<void> {
  const base = hcUrl.replace(/\/+$/, "");
  const targetUrl = `${base}${suffix}`;
  const label = suffix === "" ? "Healthchecks success" : `Healthchecks ${suffix}`;
  await requestWithRetry(
    targetUrl,
    { method: "GET", redirect: "error" },
    async (res) => {
      await res.body?.cancel().catch(() => {});
      if (!res.ok) {
        throw new Error(`${label} returned HTTP ${res.status}`);
      }
    },
    {
      ...httpOpts,
      signal,
      timeoutMs: Math.min(httpOpts.timeoutMs ?? 10_000, 10_000),
      safeUrl: label,
    },
  );
}

async function executeOwnedRun(params: {
  runId: string;
  trigger: TriggerMode;
  localMode: boolean;
  config: NightlyConfig;
  statePath: string;
  lockPath: string;
  logPath: string;
  nowFn: () => Date;
  repoDir: string;
  env: Record<string, string | undefined>;
  hardLimitMs: number;
  cleanupReserveMs: number;
  healthTimeoutMs: number;
  healthPollIntervalMs: number;
  sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  httpOpts: HttpRetryOptions;
  runCommandFn: NonNullable<NightlyDeps["runCommand"]>;
  readKeychainFn: (itemName: string, signal?: AbortSignal) => Promise<string>;
  emitForegroundStatus: boolean;
  stdoutFn: (line: string) => void;
}): Promise<number> {
  const {
    runId,
    trigger,
    localMode,
    config,
    statePath,
    lockPath,
    logPath,
    nowFn,
    repoDir,
    env,
    hardLimitMs,
    cleanupReserveMs,
    healthTimeoutMs,
    healthPollIntervalMs,
    sleepFn,
    httpOpts,
    runCommandFn,
    readKeychainFn,
    emitForegroundStatus,
    stdoutFn,
  } = params;

  const secrets: string[] = [];
  const logLine = async (line: string) => {
    const safe = redactSecrets(line, secrets);
    const stamped = `[${nowFn().toISOString()}] ${safe}\n`;
    await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
    await appendFile(logPath, stamped, { encoding: "utf8", mode: 0o600 });
  };

  let startedState: NightlyState | undefined;
  // A manual run before 05:00 leaves the day's clock run in place: it uses no clock attempt, sets
  // no attempt hour, and its success does not mark the day succeeded. Set under the lock below.
  let countsAsDayRun = true;
  let workTimer: ReturnType<typeof setTimeout> | undefined;
  let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
  const workController = new AbortController();
  let interruptedSignal: NodeJS.Signals | undefined;
  let activeCleanupController: AbortController | undefined;
  let failurePassRan = false;
  const onProcessSignal = (sig: NodeJS.Signals) => {
    const isFirstSignal = interruptedSignal === undefined;
    interruptedSignal = sig;
    if (isFirstSignal) {
      workController.abort(new Error(`Terminated by ${sig}`));
    }
    if (activeCleanupController) {
      activeCleanupController.abort(new Error(`Terminated by ${sig}`));
    }
  };

  process.on("SIGINT", onProcessSignal);
  process.on("SIGTERM", onProcessSignal);
  const runStartMs = Date.now();
  const hardDeadlineMs = runStartMs + hardLimitMs;
  const workTimeoutMs = Math.max(1, hardLimitMs - cleanupReserveMs);
  workTimer = setTimeout(() => {
    workController.abort(
      new StageError("deadline", `Run exceeded ${Math.round(workTimeoutMs / 1000)}s work deadline`),
    );
  }, workTimeoutMs);

  let ingestSummary: IngestSummary | null = null;
  let storedBooklets: StoredBookletSummary[] = [];
  let rereadSummary: IngestSummary | null = null;
  let publishSummary: PublishSummary | null = null;
  let rowsWrittenToday: number | null = null;
  let stageError: { stage: string; message: string } | undefined;
  let hcUrl: string | undefined;
  let ingestToken: string | undefined;
  let accessService: { clientId: string; clientSecret: string } | null = null;
  let reportDelivered = false;
  let finalOutcome: ReportOutcome = "failed";

  try {
    // Recheck eligibility inside the owned lock before mutating state
    const currentState = await loadNightlyState(statePath, nowFn());
    const check = evaluateEligibility(currentState, nowFn(), trigger);
    if (!check.eligible) {
      await logLine(`Skipped under lock: ${check.reason}`);
      if (emitForegroundStatus) {
        stdoutFn(formatSingleLine(`skipped ${check.reason}`));
      }
      return 0;
    }

    // The daytime run leaves the morning's attempts and success as they are.
    const { daytime } = check;
    countsAsDayRun = !daytime && (trigger === "clock" || check.localHour >= MIN_START_LOCAL_HOUR);
    startedState = {
      ...check.normalizedState,
      date: check.localDate,
      ...(countsAsDayRun
        ? { attempts: check.normalizedState.attempts + 1, lastAttemptHour: check.localHour }
        : {}),
      ...(daytime ? { dayRunDate: check.localDate } : {}),
      lastRunId: runId,
    };
    await writeJsonAtomic(statePath, startedState, 0o600);
    await logLine(
      `Started ${daytime ? "daytime " : ""}run=${runId} trigger=${trigger} local=${localMode} attempt=${startedState.attempts} date=${startedState.date} hour=${check.localHour}`,
    );

    // 1. Load credentials before checkout preparation so preflight errors can ping/report
    if (localMode && config.local) {
      ingestToken = config.local.ingestToken;
      // Healthchecks watches the morning run: a daytime ping would move its next expected time.
      hcUrl = daytime ? undefined : config.local.healthchecksUrl;
      secrets.push(ingestToken, config.local.healthchecksUrl);
    } else {
      try {
        ingestToken = await readKeychainFn(KEYCHAIN_INGEST_TOKEN, workController.signal);
        secrets.push(ingestToken);
        if (!daytime) {
          hcUrl = await readKeychainFn(KEYCHAIN_HC_URL, workController.signal);
          secrets.push(hcUrl);
        }
        accessService = await readAccessServiceToken(readKeychainFn, workController.signal);
        if (accessService !== null) {
          secrets.push(accessService.clientId, accessService.clientSecret);
        } else {
          await logLine(
            "Cloudflare Access service token is not set (Keychain items diveten-access-client-id and diveten-access-client-secret are absent); requests go without it",
          );
        }
      } catch (err) {
        throw new StageError(
          "secrets",
          redactSecrets(err instanceof Error ? err.message : String(err), secrets),
        );
      }
    }

    // 2. Refuse dirty dedicated checkout, then fetch and detached-checkout origin/main
    const statusRes = await runCommandFn("git", ["status", "--porcelain"], {
      cwd: repoDir,
      env: buildSafeBaseEnv(env),
      signal: workController.signal,
    });
    if (statusRes.timedOut || workController.signal.aborted) {
      throw new StageError("deadline", "Aborted during git status check");
    }
    if (statusRes.exitCode !== 0) {
      throw new StageError(
        "git-status",
        redactSecrets(
          statusRes.stderr.trim() || `git status exited ${statusRes.exitCode}`,
          secrets,
        ),
      );
    }
    if (statusRes.stdout.trim().length > 0) {
      throw new StageError(
        "git-status",
        "Refusing dirty checkout: uncommitted or untracked files present",
      );
    }

    const fetchRes = await runCommandFn("git", ["fetch", "origin"], {
      cwd: repoDir,
      env: buildSafeBaseEnv(env),
      signal: workController.signal,
    });
    if (fetchRes.timedOut || workController.signal.aborted) {
      throw new StageError("deadline", "Aborted during git fetch origin");
    }
    if (fetchRes.exitCode !== 0) {
      throw new StageError(
        "git-fetch",
        redactSecrets(fetchRes.stderr.trim() || `git fetch exited ${fetchRes.exitCode}`, secrets),
      );
    }

    const checkoutRes = await runCommandFn("git", ["checkout", "--detach", "origin/main"], {
      cwd: repoDir,
      env: buildSafeBaseEnv(env),
      signal: workController.signal,
    });
    if (checkoutRes.timedOut || workController.signal.aborted) {
      throw new StageError("deadline", "Aborted during git checkout");
    }
    if (checkoutRes.exitCode !== 0) {
      throw new StageError(
        "git-checkout",
        redactSecrets(
          checkoutRes.stderr.trim() || `git checkout exited ${checkoutRes.exitCode}`,
          secrets,
        ),
      );
    }
    await logLine("Checkout updated cleanly to detached origin/main");

    // 3. Install dependencies with frozen lockfile
    const installRes = await runCommandFn(process.execPath, ["install", "--frozen-lockfile"], {
      cwd: repoDir,
      env: buildSafeBaseEnv(env),
      signal: workController.signal,
    });
    if (installRes.timedOut || workController.signal.aborted) {
      throw new StageError("deadline", "Aborted during bun install");
    }
    if (installRes.exitCode !== 0) {
      throw new StageError(
        "install",
        redactSecrets(
          installRes.stderr.trim() ||
            installRes.stdout.trim() ||
            `bun install exited ${installRes.exitCode}`,
          secrets,
        ),
      );
    }
    await logLine("Dependencies checked with bun install --frozen-lockfile");

    // 4. Verify poppler major.minor against .poppler-version
    let requiredPoppler: string;
    try {
      requiredPoppler = (await readFile(join(repoDir, ".poppler-version"), "utf8")).trim();
    } catch (err) {
      throw new StageError(
        "poppler",
        `Cannot read .poppler-version: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const popplerRes = await runCommandFn("pdftotext", ["-v"], {
      cwd: repoDir,
      env: { PATH: buildIngestEnv(env).PATH ?? "/usr/bin:/bin" },
      signal: workController.signal,
    });
    if (popplerRes.timedOut || workController.signal.aborted) {
      throw new StageError("deadline", "Aborted during poppler version check");
    }
    const combinedPoppler = `${popplerRes.stdout}\n${popplerRes.stderr}`;
    const parsedPoppler = parsePopplerVersion(combinedPoppler);
    if (popplerRes.exitCode !== 0 || !parsedPoppler) {
      throw new StageError(
        "poppler",
        `Poppler check failed (required ${requiredPoppler}): ${redactSecrets(
          combinedPoppler.trim() || `pdftotext -v exited ${popplerRes.exitCode}`,
          secrets,
        )}`,
      );
    }
    if (parsedPoppler.majorMinor !== requiredPoppler) {
      throw new StageError(
        "poppler",
        `Poppler version mismatch: found ${parsedPoppler.full} (${parsedPoppler.majorMinor}), required ${requiredPoppler}`,
      );
    }
    await logLine(`Poppler verified: ${parsedPoppler.full} (required ${requiredPoppler})`);

    // 5. Wait up to 120s for /api/health
    const apiUrl = localMode && config.local ? config.local.apiUrl : PRODUCTION_API_URL;
    await waitForWorkerHealth(
      apiUrl,
      healthTimeoutMs,
      healthPollIntervalMs,
      sleepFn,
      httpOpts,
      workController.signal,
      logLine,
      { headers: accessServiceTokenHeaders(accessService), refusalHint: !localMode },
    );

    // 6. Healthchecks /start
    if (hcUrl !== undefined) {
      try {
        await pingHealthchecks(hcUrl, "/start", httpOpts, workController.signal);
        await logLine("Healthchecks /start pinged");
      } catch (err) {
        throw new StageError(
          "healthchecks-start",
          redactSecrets(err instanceof Error ? err.message : String(err), secrets),
        );
      }
    }

    // 7. Run ingest CLI: the re-read pass, then the new-booklet pass, both inside the UTC day's
    // row budget (`DAILY_INGEST_ROW_BUDGET`, shared with every other run that UTC day)
    const runIngestPass = async (stage: "ingest" | "reread", extraArgs: readonly string[]) => {
      const label = stage === "ingest" ? "Ingest" : "Re-read";
      const passArgs = ["run", "ingest"];
      const passEnv = buildIngestEnv(env);
      passEnv.INGEST_TOKEN = ingestToken;
      if (localMode && config.local) {
        passArgs.push("--local", "--api-url", config.local.apiUrl);
        // A re-read takes its files from the Worker's storage and visits no source page.
        if (stage === "ingest") {
          for (const page of config.local.sourcePages) {
            passArgs.push("--source-page", page);
          }
        }
      } else {
        passEnv.INGEST_API_URL = PRODUCTION_API_URL;
        if (accessService !== null) {
          passEnv.CF_ACCESS_CLIENT_ID = accessService.clientId;
          passEnv.CF_ACCESS_CLIENT_SECRET = accessService.clientSecret;
        }
      }
      passArgs.push(...extraArgs);
      // Listed booklets and database meets stop being started early enough for the publish step.
      if (stage === "ingest") {
        const left = hardDeadlineMs - cleanupReserveMs - PUBLISH_RESERVE_MS - Date.now();
        passArgs.push("--max-seconds", String(Math.max(0, Math.floor(left / 1000))));
      }

      const res = await runCommandFn(process.execPath, passArgs, {
        cwd: repoDir,
        env: passEnv,
        signal: workController.signal,
      });
      if (res.stdout.trim().length > 0) {
        await logLine(`${stage} stdout:\n${res.stdout.trim()}`);
      }
      if (res.stderr.trim().length > 0) {
        await logLine(`${stage} stderr:\n${res.stderr.trim()}`);
      }

      // The caller keeps the counts before throwing, so a failed pass still reports them.
      const parsed = parseIngestStdout(res.stdout);
      const exitMessage = redactSecrets(
        res.stderr.trim() || `${stage} exited with code ${res.exitCode}`,
        secrets,
      );
      let failure: StageError | undefined;
      if (res.timedOut || workController.signal.aborted) {
        failure = new StageError(
          "deadline",
          interruptedSignal
            ? `${label} terminated by ${interruptedSignal}`
            : `${label} terminated at work deadline`,
        );
      } else if (!parsed.summary) {
        failure = new StageError(
          stage,
          res.exitCode !== 0 ? exitMessage : "missing or malformed final summary JSON",
        );
      } else if (res.exitCode !== 0 && !passFailed(parsed.summary)) {
        failure = new StageError(stage, exitMessage);
      }
      return { parsed, failure };
    };

    const utcDateOf = (date: Date) => date.toISOString().slice(0, 10);
    const runState: NightlyState = startedState;
    const savedUtcDate = runState.budgetUtcDate;
    // Rows the state from before this run counts for `utcDate`. A saved date after it is the crash
    // marker of a pass that could run past 00:00 UTC, and that pass may have written on `utcDate`.
    const rowsUsedBefore = (utcDate: string) => {
      if (savedUtcDate === undefined || savedUtcDate < utcDate) return 0;
      return savedUtcDate === utcDate
        ? (runState.rowsWrittenToday ?? DAILY_INGEST_ROW_BUDGET)
        : DAILY_INGEST_ROW_BUDGET;
    };
    let budgetUtcDate = utcDateOf(nowFn());
    let rowsToday = rowsUsedBefore(budgetUtcDate);
    rowsWrittenToday = rowsToday;
    // A crash marker for a later day stays until that day: it already spends the earlier one.
    const saveRowsToday = async (utcDate: string, rows: number) => {
      startedState =
        savedUtcDate !== undefined && savedUtcDate > utcDate
          ? runState
          : { ...runState, budgetUtcDate: utcDate, rowsWrittenToday: rows };
      await writeJsonAtomic(statePath, startedState, 0o600);
    };
    // Each pass gets what is left of the UTC day it starts on. While it runs, the state counts the
    // whole budget as spent on the UTC day of the run's hard deadline, the last moment the pass can
    // write, so a crash mid-pass never lets a later run write more that day, even when the pass
    // ran past 00:00 UTC. Afterwards the state keeps the rows the pass counted (`rowsWritten`,
    // uncertain booklets at their ceiling); a pass without a summary may have written rows it
    // cannot count and spends the whole day. A pass that started before 00:00 UTC and ended after
    // may have written all its rows on the new day, so they all count for it. The state is saved
    // before a pass failure is thrown.
    const runBudgetedPass = async (stage: "ingest" | "reread", extraArgs: readonly string[]) => {
      const label = stage === "ingest" ? "Ingest" : "Re-read";
      const startUtcDate = utcDateOf(nowFn());
      if (startUtcDate !== budgetUtcDate) {
        // 00:00 UTC passed after the previous pass ended: its rows stay with the old day.
        budgetUtcDate = startUtcDate;
        rowsToday = rowsUsedBefore(budgetUtcDate);
      }
      const remaining = Math.max(0, DAILY_INGEST_ROW_BUDGET - rowsToday);
      const deadlineUtcDate = utcDateOf(
        new Date(nowFn().getTime() + Math.max(0, hardDeadlineMs - Date.now())),
      );
      try {
        await saveRowsToday(deadlineUtcDate, DAILY_INGEST_ROW_BUDGET);
      } catch (err) {
        throw new StageError(
          "state",
          redactSecrets(err instanceof Error ? err.message : String(err), secrets),
        );
      }
      await logLine(
        `${label} pass started: up to ${remaining} rows, ${rowsToday} of ${DAILY_INGEST_ROW_BUDGET} used on UTC date ${budgetUtcDate}`,
      );
      const pass = await runIngestPass(stage, [...extraArgs, "--max-rows", String(remaining)]);
      const endUtcDate = utcDateOf(nowFn());
      if (endUtcDate !== budgetUtcDate) {
        await logLine(
          `${label} pass ended after 00:00 UTC: its rows count for UTC date ${endUtcDate}`,
        ).catch(() => {});
        budgetUtcDate = endUtcDate;
        rowsToday = rowsUsedBefore(budgetUtcDate);
      }
      rowsToday = pass.parsed.summary
        ? rowsToday + pass.parsed.summary.rowsWritten
        : DAILY_INGEST_ROW_BUDGET;
      rowsWrittenToday = rowsToday;
      try {
        await saveRowsToday(budgetUtcDate, rowsToday);
      } catch (err) {
        const message = redactSecrets(err instanceof Error ? err.message : String(err), secrets);
        // The final state save retries; a pass failure stays the reported cause.
        if (!pass.failure) throw new StageError("state", message);
        await logLine(`Failed to persist rowsWrittenToday: ${message}`);
      }
      return pass;
    };

    // Re-read stored booklets with an older parser version first: after a reload migration the
    // stored, published meets come back before the day's rows go to new, unpublished booklets.
    const rereadPass = await runBudgetedPass("reread", ["--reread"]);
    rereadSummary = rereadPass.parsed.summary;
    // Without a summary the re-read pass spent the rest of the day, and a deadline or signal
    // leaves no time: the new-booklet pass is skipped and the failure reported.
    if (rereadPass.failure && (!rereadSummary || rereadPass.failure.stage === "deadline")) {
      throw rereadPass.failure;
    }

    // New booklets get the rows left, even after failed re-reads: the row budget already charged
    // them, so one bad stored file must not block new results. Failed booklets in either pass
    // still fail the run.
    const ingestPass = await runBudgetedPass("ingest", []);
    ingestSummary = ingestPass.parsed.summary;
    storedBooklets = ingestPass.parsed.booklets;

    // Publish the ready meets of every stored booklet, also after a failed booklet: one bad file
    // must not keep complete meets hidden. Held meets never fail the run; a failed call does, but
    // an earlier pass failure stays the reported cause.
    let publishFailure: StageError | undefined;
    try {
      publishSummary = await publishReadyMeets(
        apiUrl,
        ingestToken as string,
        accessServiceTokenHeaders(accessService),
        { ...httpOpts, accessProtected: !localMode },
        workController.signal,
      );
    } catch (err) {
      publishFailure = new StageError(
        "publish",
        redactSecrets(err instanceof Error ? err.message : String(err), secrets),
      );
    }
    if (publishSummary) {
      await logLine(`Publish: ${formatPublishCounts(publishSummary)}`);
      const leftAlone = formatLeftAlone(publishSummary);
      if (leftAlone !== null) await logLine(`Left alone: ${leftAlone}`);
      await logLine(formatStoredRows(publishSummary.storedRows));
      for (const meet of publishSummary.publishedMeets) {
        await logLine(`Published ${meet.slug} (${meet.name})`);
      }
      for (const held of publishSummary.heldMeets) {
        await logLine(`Held ${held.slug} (${held.name}): ${held.reasons.join(", ")}`);
      }
    }
    if (rereadPass.failure) throw rereadPass.failure;
    if (ingestPass.failure) throw ingestPass.failure;
    if (publishFailure) throw publishFailure;
  } catch (err) {
    if (err instanceof StageError) {
      stageError = { stage: err.stage, message: redactSecrets(err.message, secrets) };
    } else if (interruptedSignal) {
      stageError = { stage: "signal", message: `Terminated by ${interruptedSignal}` };
    } else if (workController.signal.aborted) {
      stageError = { stage: "deadline", message: "Work deadline exceeded" };
    } else {
      stageError = {
        stage: "runner",
        message: redactSecrets(err instanceof Error ? err.message : String(err), secrets),
      };
    }
    await logLine(`Stage error [${stageError.stage}]: ${stageError.message}`).catch(() => {});
  } finally {
    clearTimeout(workTimer);

    try {
      if (startedState) {
        const remainingMs = Math.max(1, hardDeadlineMs - Date.now());
        const cleanupController = new AbortController();
        activeCleanupController = cleanupController;
        cleanupTimer = setTimeout(() => {
          cleanupController.abort(new Error("Hard run deadline reached during cleanup"));
        }, remainingMs);

        const runFailurePass = async (reason: string) => {
          if (failurePassRan) return;
          failurePassRan = true;
          finalOutcome = "failed";
          reportDelivered = false;

          if (stageError?.stage === "state") {
            // Retain already known state-write error in failure report/log
          } else if (interruptedSignal) {
            stageError = { stage: "signal", message: `Terminated by ${interruptedSignal}` };
          } else if (!stageError) {
            stageError = { stage: "cleanup", message: reason };
          }

          const remainingTotalMs = hardDeadlineMs - Date.now();
          if (remainingTotalMs <= 0) return;
          const passBudgetMs = Math.max(1, Math.min(cleanupReserveMs, remainingTotalMs));
          const passController = new AbortController();
          activeCleanupController = passController;
          const passTimer = setTimeout(() => {
            passController.abort(new Error("Failure notification pass deadline reached"));
          }, passBudgetMs);

          const passStartMs = Date.now();

          try {
            if (hcUrl) {
              const pingBudgetMs = Math.max(1, Math.floor(passBudgetMs / 2));
              const pingController = new AbortController();
              const onPassAbort = () => pingController.abort(passController.signal.reason);
              passController.signal.addEventListener("abort", onPassAbort, { once: true });
              const pingTimer = setTimeout(() => {
                pingController.abort(new Error("Healthchecks ping timed out"));
              }, pingBudgetMs);
              try {
                await pingHealthchecks(hcUrl, "/fail", httpOpts, pingController.signal);
                await logLine("Healthchecks /fail pinged (failure pass)").catch(() => {});
              } catch (pingErr) {
                const safePingMsg = redactSecrets(
                  pingErr instanceof Error ? pingErr.message : String(pingErr),
                  secrets,
                );
                await logLine(
                  `Healthchecks /fail ping failed (failure pass): ${safePingMsg}`,
                ).catch(() => {});
              } finally {
                clearTimeout(pingTimer);
                passController.signal.removeEventListener("abort", onPassAbort);
              }
            }

            const elapsedMs = Date.now() - passStartMs;
            const reportRemainingMs = Math.max(1, passBudgetMs - elapsedMs);
            if (!passController.signal.aborted && reportRemainingMs > 0) {
              const formatted = formatReportOutcomeAndSummary({
                summary: ingestSummary,
                booklets: storedBooklets,
                reread: rereadSummary,
                publish: publishSummary,
                rowsWrittenToday,
                stageError,
              });
              const safeSummary = redactSecrets(formatted.summaryText, secrets);
              const reportBase =
                localMode && config.local
                  ? config.local.reportCommand
                  : [process.execPath, REPORTER_SCRIPT_PATH];
              const reportCmd = reportBase[0];
              const reportArgs = [
                ...reportBase.slice(1),
                "--session",
                config.sessionId,
                "--job",
                JOB_NAME,
                "--outcome",
                "failed",
                "--summary",
                safeSummary,
                "--details",
                logPath,
              ];

              const reportRes = await runCommandFn(reportCmd, reportArgs, {
                cwd: repoDir,
                env: buildSafeBaseEnv(env),
                signal: passController.signal,
              });

              if (reportRes.exitCode === 0 && !reportRes.timedOut) {
                reportDelivered = true;
                await logLine(`Correction report delivered (failed): ${safeSummary}`).catch(
                  () => {},
                );
              } else {
                reportDelivered = false;
                const reportErr = redactSecrets(
                  reportRes.stderr.trim() ||
                    reportRes.stdout.trim() ||
                    `reporter exited ${reportRes.exitCode}`,
                  secrets,
                );
                await logLine(`Correction report delivery failed: ${reportErr}`).catch(() => {});
              }
            }
          } catch (err) {
            await logLine(
              `Failure notification pass error: ${redactSecrets(err instanceof Error ? err.message : String(err), secrets)}`,
            ).catch(() => {});
          } finally {
            clearTimeout(passTimer);
            activeCleanupController = undefined;
          }
        };

        try {
          // Determine if ingest succeeded cleanly before pinging Healthchecks
          const ingestSucceeded =
            !stageError &&
            ingestSummary !== null &&
            !passFailed(ingestSummary) &&
            (rereadSummary === null || !passFailed(rereadSummary));

          if (hcUrl) {
            const pingController = new AbortController();
            const pingBudgetMs =
              !ingestSucceeded && remainingMs <= cleanupReserveMs
                ? Math.max(1, Math.floor(remainingMs / 2))
                : remainingMs;
            const onCleanupAbort = () => pingController.abort(cleanupController.signal.reason);
            cleanupController.signal.addEventListener("abort", onCleanupAbort, { once: true });
            const pingTimer = setTimeout(() => {
              pingController.abort(new Error("Healthchecks ping timed out within cleanup budget"));
            }, pingBudgetMs);
            try {
              await pingHealthchecks(
                hcUrl,
                ingestSucceeded ? "" : "/fail",
                httpOpts,
                pingController.signal,
              );
              await logLine(
                ingestSucceeded ? "Healthchecks success pinged" : "Healthchecks /fail pinged",
              ).catch(() => {});
            } catch (pingErr) {
              const safePingMsg = redactSecrets(
                pingErr instanceof Error ? pingErr.message : String(pingErr),
                secrets,
              );
              await logLine(`Healthchecks ping failed: ${safePingMsg}`).catch(() => {});
              if (!stageError) {
                stageError = {
                  stage: ingestSucceeded ? "healthchecks-success" : "healthchecks-fail",
                  message: safePingMsg,
                };
              }
            } finally {
              clearTimeout(pingTimer);
              cleanupController.signal.removeEventListener("abort", onCleanupAbort);
            }
          }

          const formatted = formatReportOutcomeAndSummary({
            summary: ingestSummary,
            booklets: storedBooklets,
            reread: rereadSummary,
            publish: publishSummary,
            rowsWrittenToday,
            stageError,
          });
          const safeSummary = redactSecrets(formatted.summaryText, secrets);
          finalOutcome = formatted.outcome;

          const reportBase =
            localMode && config.local
              ? config.local.reportCommand
              : [process.execPath, REPORTER_SCRIPT_PATH];
          const reportCmd = reportBase[0];
          const reportArgs = [
            ...reportBase.slice(1),
            "--session",
            config.sessionId,
            "--job",
            JOB_NAME,
            "--outcome",
            finalOutcome,
            "--summary",
            safeSummary,
            "--details",
            logPath,
          ];

          const reportRes = await runCommandFn(reportCmd, reportArgs, {
            cwd: repoDir,
            env: buildSafeBaseEnv(env),
            signal: cleanupController.signal,
          });

          if (reportRes.exitCode === 0 && !reportRes.timedOut) {
            reportDelivered = true;
            await logLine(`Report delivered (${finalOutcome}): ${safeSummary}`).catch(() => {});
          } else {
            reportDelivered = false;
            finalOutcome = "failed";
            const reportErr = redactSecrets(
              reportRes.stderr.trim() ||
                reportRes.stdout.trim() ||
                `reporter exited ${reportRes.exitCode}`,
              secrets,
            );
            await logLine(`Report delivery failed: ${reportErr}`).catch(() => {});
          }
        } catch (cleanupErr) {
          await logLine(
            `Initial cleanup interrupted: ${redactSecrets(cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr), secrets)}`,
          ).catch(() => {});
        } finally {
          clearTimeout(cleanupTimer);
          activeCleanupController = undefined;
        }

        const reconcileTermination = async () => {
          if (interruptedSignal !== undefined) {
            finalOutcome = "failed";
            if (stageError?.stage !== "state") {
              stageError = { stage: "signal", message: `Terminated by ${interruptedSignal}` };
            }
            if (!failurePassRan) {
              await runFailurePass(`Terminated by ${interruptedSignal}`);
            }
          }
        };

        await reconcileTermination();

        const completedAt = nowFn().toISOString();
        if (interruptedSignal !== undefined) {
          await reconcileTermination();
        }
        const terminationSnapshot = interruptedSignal;

        const finalState: NightlyState = {
          ...startedState,
          succeeded:
            startedState.succeeded ||
            (countsAsDayRun && finalOutcome !== "failed" && reportDelivered),
          lastOutcome: finalOutcome,
          lastCompletedAt: completedAt,
          backlog: ingestSummary?.deferred,
        };
        try {
          await writeJsonAtomic(statePath, finalState, 0o600);

          if (terminationSnapshot === undefined && interruptedSignal !== undefined) {
            await reconcileTermination();
            const correctedState: NightlyState = {
              ...startedState,
              succeeded: startedState.succeeded,
              lastOutcome: "failed",
              lastCompletedAt: nowFn().toISOString(),
            };
            await writeJsonAtomic(statePath, correctedState, 0o600);
          }
        } catch (stateErr) {
          const safeStateMsg = redactSecrets(
            stateErr instanceof Error ? stateErr.message : String(stateErr),
            secrets,
          );
          await logLine(`Failed to persist final state: ${safeStateMsg}`).catch(() => {});
          stageError = { stage: "state", message: safeStateMsg };
          finalOutcome = "failed";

          if (reportDelivered && !failurePassRan) {
            await runFailurePass(safeStateMsg);
          } else {
            reportDelivered = false;
          }
        }
      }
    } finally {
      clearTimeout(cleanupTimer);
      try {
        releaseLockIfOwned(lockPath, runId, process.pid);
      } finally {
        process.off("SIGINT", onProcessSignal);
        process.off("SIGTERM", onProcessSignal);
      }
    }
  }

  if (emitForegroundStatus && startedState) {
    if (finalOutcome === "failed" || !reportDelivered || interruptedSignal !== undefined) {
      stdoutFn(formatSingleLine(`failed at ${reportStage(stageError?.stage)} log=${logPath}`));
    } else {
      stdoutFn(formatSingleLine(`completed ${runId} outcome=${finalOutcome} log=${logPath}`));
    }
  }

  return finalOutcome === "failed" || !reportDelivered || interruptedSignal !== undefined ? 1 : 0;
}
export async function runNightly(argv: string[], deps: NightlyDeps = {}): Promise<number> {
  const nowFn = deps.now ?? (() => new Date());
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? env.HOME ?? homedir();
  const repoDir = deps.repoDir ?? resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const scriptPath = deps.scriptPath ?? fileURLToPath(import.meta.url);
  const hardLimitMs = deps.hardLimitMs ?? DEFAULT_HARD_LIMIT_MS;
  const cleanupReserveMs = deps.cleanupReserveMs ?? DEFAULT_CLEANUP_RESERVE_MS;
  const healthTimeoutMs = deps.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const healthPollIntervalMs = deps.healthPollIntervalMs ?? DEFAULT_HEALTH_POLL_INTERVAL_MS;
  const handoffTimeoutMs = deps.handoffTimeoutMs ?? DEFAULT_HANDOFF_TIMEOUT_MS;
  const sleepFn = deps.sleep ?? sleepWithSignal;
  const httpOpts = deps.http ?? {};
  const runCommandFn = deps.runCommand ?? runProcessGroup;
  const readKeychainFn =
    deps.readKeychainSecret ??
    ((itemName, signal) => defaultReadKeychainSecret(itemName, runCommandFn, repoDir, env, signal));
  const spawnDetachedFn = deps.spawnDetached ?? defaultSpawnDetached;
  const stdoutFn =
    deps.stdout ??
    ((line: string) => {
      process.stdout.write(`${formatSingleLine(line)}\n`);
    });

  const configDir = join(homeDir, ".config", "diveten-nightly");
  const configPath = join(configDir, "config.json");
  const statePath = join(configDir, "state.json");
  const lockPath = join(configDir, "run.lock");
  const logsDir = join(homeDir, "Library", "Logs", "diveten-nightly");

  let parsedArgs: ParsedNightlyArgs;
  try {
    parsedArgs = parseNightlyArgs(argv, env);
  } catch (err) {
    stdoutFn(`failed ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  let config: NightlyConfig;
  try {
    config = await loadNightlyConfig(configPath, parsedArgs.local);
  } catch (err) {
    stdoutFn(`failed ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  if (parsedArgs.mode === "run") {
    const runId = parsedArgs.runId as string;
    const logPath = parsedArgs.logPath as string;
    const owned = await waitForLockOwnership(
      lockPath,
      runId,
      process.pid,
      handoffTimeoutMs,
      sleepFn,
    );
    if (!owned) {
      return 1;
    }

    return executeOwnedRun({
      runId,
      trigger: parsedArgs.trigger,
      localMode: parsedArgs.local,
      config,
      statePath,
      lockPath,
      logPath,
      nowFn,
      repoDir,
      env,
      hardLimitMs,
      cleanupReserveMs,
      healthTimeoutMs,
      healthPollIntervalMs,
      sleepFn,
      httpOpts,
      runCommandFn,
      readKeychainFn,
      emitForegroundStatus: false,
      stdoutFn,
    });
  }

  // Foreground or --schedule startup checks
  let initialState: NightlyState | null;
  try {
    initialState = await loadNightlyState(statePath, nowFn());
  } catch (err) {
    stdoutFn(`failed ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  const initialCheck = evaluateEligibility(initialState, nowFn(), parsedArgs.trigger);
  if (!initialCheck.eligible) {
    stdoutFn(`skipped ${initialCheck.reason}`);
    return 0;
  }

  const runId = crypto.randomUUID();
  const startedAt = nowFn().toISOString();
  const { daytime } = initialCheck;
  const lock: LockRecord = {
    runId,
    pid: process.pid,
    owner: parsedArgs.mode === "schedule" ? "parent" : "foreground",
    startedAt,
    trigger: parsedArgs.trigger,
    daytime,
  };
  const claimed =
    (await claimLockExclusive(lockPath, lock)) ||
    ((await removeStaleDayLock(lockPath, nowFn())) && (await claimLockExclusive(lockPath, lock)));
  if (!claimed) {
    stdoutFn("skipped run in progress");
    return 0;
  }

  const logPath = join(logsDir, `${formatUtcTimestamp(nowFn())}-${runId}.log`);

  if (parsedArgs.mode === "foreground") {
    return executeOwnedRun({
      runId,
      trigger: parsedArgs.trigger,
      localMode: parsedArgs.local,
      config,
      statePath,
      lockPath,
      logPath,
      nowFn,
      repoDir,
      env,
      hardLimitMs,
      cleanupReserveMs,
      healthTimeoutMs,
      healthPollIntervalMs,
      sleepFn,
      httpOpts,
      runCommandFn,
      readKeychainFn,
      emitForegroundStatus: true,
      stdoutFn,
    });
  }

  // --schedule mode: recheck eligibility under lock, spawn detached child, hand off lock, exit < 5s
  let handle: DetachedHandle | undefined;
  let handedOff = false;
  try {
    const stateUnderLock = await loadNightlyState(statePath, nowFn());
    const recheck = evaluateEligibility(stateUnderLock, nowFn(), parsedArgs.trigger);
    if (!recheck.eligible) {
      releaseLockIfOwned(lockPath, runId, process.pid);
      stdoutFn(`skipped ${recheck.reason}`);
      return 0;
    }

    const childArgs = [
      scriptPath,
      "--run",
      "--run-id",
      runId,
      "--trigger",
      parsedArgs.trigger,
      "--log",
      logPath,
      ...(parsedArgs.local ? ["--local"] : []),
    ];
    const childEnv: Record<string, string | undefined> = {
      ...buildSafeBaseEnv(env),
      HOME: homeDir,
      CHAT_SCHEDULE_TRIGGER: parsedArgs.trigger,
    };

    handle = await spawnDetachedFn(childArgs, { cwd: repoDir, env: childEnv, logPath });

    await handoffLockRecord(lockPath, runId, process.pid, {
      runId,
      pid: handle.pid,
      owner: "child",
      startedAt,
      trigger: parsedArgs.trigger,
      daytime,
    });
    handedOff = true;

    handle.closeHandles();
    handle.unref();

    stdoutFn(`started ${runId} log=${logPath}`);
    return 0;
  } catch (err) {
    if (!handedOff) {
      if (handle) {
        await handle.terminate().catch(() => {});
        handle.closeHandles();
      }
      releaseLockIfOwned(lockPath, runId, process.pid);
    }
    stdoutFn(`failed ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (import.meta.main) {
  runNightly(process.argv.slice(2))
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      process.stdout.write(
        `failed ${formatSingleLine(err instanceof Error ? err.message : String(err))}\n`,
      );
      process.exit(1);
    });
}
