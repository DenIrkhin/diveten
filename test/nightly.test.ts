import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type ChildProcess, execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, watch } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { HttpRetryOptions } from "../ingest/http.ts";
import type { IngestSummary } from "../ingest/index.ts";
import {
  DEFAULT_HARD_LIMIT_MS,
  evaluateEligibility,
  formatLeftAlone,
  formatPublishCounts,
  formatReportOutcomeAndSummary,
  KEYCHAIN_ACCESS_CLIENT_ID,
  KEYCHAIN_ACCESS_CLIENT_SECRET,
  KEYCHAIN_HC_URL,
  KEYCHAIN_INGEST_TOKEN,
  KeychainItemNotFoundError,
  loadNightlyConfig,
  loadNightlyState,
  type NightlyDeps,
  type NightlyState,
  normalizeTrigger,
  PRODUCTION_API_URL,
  PUBLISH_RESERVE_MS,
  parseIngestStdout,
  parsePopplerVersion,
  REPORTER_SCRIPT_PATH,
  reportStage,
  runNightly,
  runProcessGroup,
  writeJsonAtomic,
} from "../scripts/nightly.ts";
import { DAILY_INGEST_ROW_BUDGET } from "../src/ingest/budget.ts";

const TEST_SESSION_ID = "00000000-0000-4000-8000-000000000001";
const REPO_ROOT = resolve(import.meta.dir, "..");

const PUBLISH_PATH = "/api/ingest/publish";
// The publish step's reply when no meet is ready or held: every fake API a run can reach it on
// answers this.
const EMPTY_PUBLISH_REPLY = {
  published: 0,
  held: 0,
  outOfScope: 0,
  outOfScopeReasons: {},
  reasons: {},
  heldMeets: [],
};

/** The answer of a fake API to a request that is not health or Healthchecks. */
function fakeApiReply(url: string): Response {
  return new URL(url).pathname === PUBLISH_PATH
    ? Response.json(EMPTY_PUBLISH_REPLY)
    : Response.json({ ok: true });
}

function computeMiddayTimezone(now: Date = new Date()): string {
  const offset = 12 - now.getUTCHours();
  if (offset === 0) return "Etc/GMT0";
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
}

async function writeLocalConfig(
  homeDir: string,
  overrides: Partial<{
    sessionId: string;
    apiUrl: string;
    sourcePages: string[];
    ingestToken: string;
    healthchecksUrl: string;
    reportCommand: string[];
  }> = {},
): Promise<string> {
  const configDir = join(homeDir, ".config", "diveten-nightly");
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const configPath = join(configDir, "config.json");
  await writeFile(
    configPath,
    JSON.stringify(
      {
        sessionId: overrides.sessionId ?? TEST_SESSION_ID,
        local: {
          apiUrl: overrides.apiUrl ?? "http://127.0.0.1:8787",
          sourcePages: overrides.sourcePages ?? ["http://127.0.0.1:8793/season"],
          ingestToken: overrides.ingestToken ?? "local-test-token-secret",
          healthchecksUrl: overrides.healthchecksUrl ?? "http://127.0.0.1:8793/hc/secret-hc-id",
          reportCommand: overrides.reportCommand ?? ["echo", "report"],
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  return configPath;
}

async function writeProdConfig(homeDir: string, sessionId = TEST_SESSION_ID): Promise<string> {
  const configDir = join(homeDir, ".config", "diveten-nightly");
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const configPath = join(configDir, "config.json");
  await writeFile(configPath, JSON.stringify({ sessionId }, null, 2), "utf8");
  return configPath;
}

interface FakeIngestPass {
  exitCode: number;
  stdout: string;
  stderr?: string;
}

function ingestSummaryLine(counts: Partial<IngestSummary>): string {
  return JSON.stringify({
    ingested: 0,
    skipped: 0,
    unsupported: 0,
    deferred: 0,
    failed: 0,
    candidatesInserted: 0,
    rowsWritten: 0,
    ...counts,
  });
}

// Every stored booklet already current: the re-read pass's answer when a test gives none.
const NOTHING_OUTDATED: FakeIngestPass = {
  exitCode: 0,
  stdout: ingestSummaryLine({ skipped: 26 }),
};

// Drives one --local run end to end; the new-booklet pass and the --reread pass answer separately.
// `now` may be a clock function, and `onIngest` sees each pass's args before it answers.
async function runWithFakeIngest(input: {
  homeDir: string;
  now: Date | (() => Date);
  manual?: boolean;
  newPass: FakeIngestPass;
  rereadPass?: FakeIngestPass;
  onIngest?: (args: string[]) => void;
}) {
  const ingestCalls: { args: string[]; env: Record<string, string | undefined> }[] = [];
  const reports: string[][] = [];
  const { now } = input;
  const code = await runNightly(["--local"], {
    homeDir: input.homeDir,
    repoDir: REPO_ROOT,
    now: typeof now === "function" ? now : () => now,
    env: { ...process.env, CHAT_SCHEDULE_TRIGGER: input.manual ? "manual" : undefined },
    runCommand: async (cmd, args, opts) => {
      if (cmd === "pdftotext") {
        return {
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "pdftotext version 26.10.0",
          timedOut: false,
        };
      }
      if (args[0] === "run" && args[1] === "ingest") {
        ingestCalls.push({ args, env: opts.env });
        input.onIngest?.(args);
        const pass = args.includes("--reread")
          ? (input.rereadPass ?? NOTHING_OUTDATED)
          : input.newPass;
        return {
          exitCode: pass.exitCode,
          signal: null,
          stdout: pass.stdout,
          stderr: pass.stderr ?? "",
          timedOut: false,
        };
      }
      if (cmd === "mock-report") reports.push(args);
      return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
    },
    stdout: () => {},
  });
  expect(reports).toHaveLength(1);
  const report = reports[0];
  const state = await loadNightlyState(
    join(input.homeDir, ".config", "diveten-nightly", "state.json"),
  );
  return {
    code,
    ingestCalls,
    outcome: report[report.indexOf("--outcome") + 1],
    summary: report[report.indexOf("--summary") + 1],
    logText: readFileSync(report[report.indexOf("--details") + 1], "utf8"),
    state,
  };
}

describe("nightly runner scheduling, state, locks, and reporting", () => {
  let tempRoot: string;
  let homeDir: string;
  let server: Bun.Server<unknown> | undefined;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "test-nightly-"));
    homeDir = join(tempRoot, "home");
    await mkdir(homeDir, { recursive: true, mode: 0o700 });
  });

  afterEach(async () => {
    if (server) {
      server.stop(true);
      server = undefined;
    }
    await rm(tempRoot, { recursive: true, force: true });
  });

  test("eligibility enforces local calendar time, 05:00 start, 3 attempts, same-hour suppression, manual bypass, and DST/non-UTC resets", () => {
    expect(normalizeTrigger(undefined)).toBe("clock");
    expect(normalizeTrigger("other")).toBe("clock");
    expect(normalizeTrigger("manual")).toBe("manual");

    const origTz = process.env.TZ;
    process.env.TZ = "America/Montreal";
    try {
      // 04:59 local -> skipped
      const early = new Date("2026-11-11T04:59:00-05:00");
      expect(evaluateEligibility(null, early, "clock")).toEqual({
        eligible: false,
        reason: "before 05:00 local time",
      });

      // Manual before 05:00 -> allowed
      const manualEarly = evaluateEligibility(null, early, "manual");
      expect(manualEarly.eligible).toBe(true);

      // 05:00 local -> allowed
      const atFive = new Date("2026-11-11T05:00:00-05:00");
      expect(evaluateEligibility(null, atFive, "clock").eligible).toBe(true);

      // A saved success for the local date suppresses the 05:00 clock tick. Only an older runner
      // saved one before 05:00, after a manual run at 04:30.
      const stateAfterManualSuccess = {
        date: "2026-11-11",
        attempts: 1,
        lastAttemptHour: 4,
        succeeded: true,
      };
      expect(evaluateEligibility(stateAfterManualSuccess, atFive, "clock")).toEqual({
        eligible: false,
        reason: "already succeeded today",
      });
      // Another manual still bypasses
      expect(evaluateEligibility(stateAfterManualSuccess, atFive, "manual").eligible).toBe(true);

      // Same-hour failure suppresses re-entry in hour 5, allows hour 6
      const failedHourFive = {
        date: "2026-11-11",
        attempts: 1,
        lastAttemptHour: 5,
        succeeded: false,
      };
      expect(
        evaluateEligibility(failedHourFive, new Date("2026-11-11T05:45:00-05:00"), "clock"),
      ).toEqual({
        eligible: false,
        reason: "already attempted this hour",
      });
      expect(
        evaluateEligibility(failedHourFive, new Date("2026-11-11T06:00:00-05:00"), "clock")
          .eligible,
      ).toBe(true);

      // 3 failed attempts suppresses 4th clock attempt, manual allows 4th
      const threeFailed = {
        date: "2026-11-11",
        attempts: 3,
        lastAttemptHour: 7,
        succeeded: false,
      };
      expect(
        evaluateEligibility(threeFailed, new Date("2026-11-11T08:00:00-05:00"), "clock"),
      ).toEqual({
        eligible: false,
        reason: "daily attempt limit reached",
      });
      expect(
        evaluateEligibility(threeFailed, new Date("2026-11-11T08:00:00-05:00"), "manual").eligible,
      ).toBe(true);

      // Non-UTC boundary: 2026-11-11T23:30-05:00 is 2026-11-12T04:30Z (already tomorrow in UTC!)
      // Must STILL use local date 2026-11-11 and skip!
      const lateLocal = new Date("2026-11-11T23:30:00-05:00");
      expect(evaluateEligibility(threeFailed, lateLocal, "clock")).toEqual({
        eligible: false,
        reason: "daily attempt limit reached",
      });

      // Next local day resets budget
      const nextMorning = new Date("2026-11-12T05:00:00-05:00");
      const resetRes = evaluateEligibility(threeFailed, nextMorning, "clock");
      expect(resetRes.eligible).toBe(true);
      if (resetRes.eligible) {
        expect(resetRes.normalizedState.attempts).toBe(0);
        expect(resetRes.localDate).toBe("2026-11-12");
      }

      // DST fall-back day (2026-11-01 America/Montreal): 00:30 EDT (-04:00) skipped, 05:00 EST (-05:00) allowed, 2026-11-02 resets
      const dstEarly = new Date("2026-11-01T00:30:00-04:00");
      expect(evaluateEligibility(null, dstEarly, "clock")).toEqual({
        eligible: false,
        reason: "before 05:00 local time",
      });
      const dstFive = new Date("2026-11-01T05:00:00-05:00");
      const dstFiveRes = evaluateEligibility(null, dstFive, "clock");
      expect(dstFiveRes.eligible).toBe(true);
      if (dstFiveRes.eligible) {
        expect(dstFiveRes.localDate).toBe("2026-11-01");
        expect(dstFiveRes.localHour).toBe(5);
      }
      const dstSucceeded = {
        date: "2026-11-01",
        attempts: 1,
        lastAttemptHour: 5,
        succeeded: true,
      };
      expect(
        evaluateEligibility(dstSucceeded, new Date("2026-11-02T05:00:00-05:00"), "clock").eligible,
      ).toBe(true);
    } finally {
      if (origTz !== undefined) process.env.TZ = origTz;
      else delete process.env.TZ;
    }
  });

  test("local config rejects non-loopback URLs and production config rejects local object", async () => {
    const prodWithLocal = join(homeDir, ".config", "diveten-nightly", "config.json");
    await mkdir(join(homeDir, ".config", "diveten-nightly"), { recursive: true, mode: 0o700 });
    await writeFile(
      prodWithLocal,
      JSON.stringify({
        sessionId: TEST_SESSION_ID,
        local: {
          apiUrl: "http://127.0.0.1:8787",
          sourcePages: ["http://127.0.0.1:8793/season"],
          ingestToken: "tok",
          healthchecksUrl: "http://127.0.0.1:8793/hc",
          reportCommand: ["echo"],
        },
      }),
    );
    await expect(loadNightlyConfig(prodWithLocal, false)).rejects.toThrow(
      "Refusing config with local settings without --local",
    );

    for (const badField of [
      { apiUrl: "https://diveten.com" },
      { apiUrl: "http://example.com" },
      { sourcePages: ["https://www.plongeon.qc.ca/saison-2025-2026"] },
      { healthchecksUrl: "https://hc-ping.com/abc" },
    ]) {
      const cfgPath = await writeLocalConfig(homeDir, badField);
      await expect(loadNightlyConfig(cfgPath, true)).rejects.toThrow(
        "must use HTTP on 127.0.0.1 or localhost",
      );
    }

    expect(PRODUCTION_API_URL).toBe("https://diveten.com");

    // --local ignores ambient production env vars and never calls Keychain or production reporter
    await writeLocalConfig(homeDir);
    let keychainCalled = false;
    const executedCmds: Array<{
      cmd: string;
      args: string[];
      env: Record<string, string | undefined>;
    }> = [];
    const pings: string[] = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        if (url.pathname === "/api/health") return Response.json({ ok: true });
        if (url.pathname.startsWith("/hc")) {
          pings.push(url.pathname);
          return new Response("ok", { status: 200 });
        }
        return new Response("ok");
      },
    });
    await writeLocalConfig(homeDir, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/local-only`,
      reportCommand: ["local-reporter-bin"],
    });
    const code = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 11, 6, 0, 0),
      env: {
        ...process.env,
        INGEST_TOKEN: "ambient-prod-token-must-be-ignored",
        INGEST_API_URL: PRODUCTION_API_URL,
      },
      readKeychainSecret: async () => {
        keychainCalled = true;
        throw new Error("Keychain must not be called in --local");
      },
      runCommand: async (cmd, args, opts) => {
        executedCmds.push({ cmd, args, env: opts.env });
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return {
            exitCode: 0,
            signal: null,
            stdout: JSON.stringify({
              ingested: 0,
              skipped: 2,
              unsupported: 0,
              deferred: 0,
              failed: 0,
              candidatesInserted: 0,
              rowsWritten: 0,
            }),
            stderr: "",
            timedOut: false,
          };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });

    expect(code).toBe(0);
    expect(keychainCalled).toBe(false);
    expect(pings).toEqual(["/hc/local-only/start", "/hc/local-only"]);
    const ingestCmd = executedCmds.find((c) => c.args[0] === "run" && c.args[1] === "ingest");
    expect(ingestCmd).toBeDefined();
    expect(ingestCmd?.args).toContain("--local");
    expect(ingestCmd?.env.INGEST_TOKEN).toBe("local-test-token-secret");
    expect(ingestCmd?.env.INGEST_API_URL).toBeUndefined();
    const reportCmd = executedCmds.find((c) => c.cmd === "local-reporter-bin");
    expect(reportCmd).toBeDefined();
    expect(executedCmds.some((c) => c.args.includes(REPORTER_SCRIPT_PATH))).toBe(false);
  });

  // Observed values for the A1 CHECK line, filled by the A1 tests below and printed by the last one.
  const a1: Record<string, string> = {};
  const SRC_MARKER = "SRC-MARKER-A1";
  const HEX_64 = /[0-9a-f]{64}/g;

  function healthServer(): Bun.Server<unknown> {
    return Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        if (url.pathname === "/api/health") return Response.json({ ok: true });
        return new Response("ok", { status: 200 });
      },
    });
  }

  test("a failed ingest reports fixed wording and valid hashes; the source marker stays in the private log", async () => {
    server = healthServer();
    await writeLocalConfig(homeDir, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/a1`,
      reportCommand: ["mock-report"],
    });
    const goodHash = "c".repeat(64);
    const record = (sha256: unknown, problems: unknown) =>
      JSON.stringify({ kind: "booklet", sha256, problems });
    const stdout = [
      record(goodHash, 1),
      record(`${SRC_MARKER}${"0".repeat(64)}`.slice(0, 64), 2),
      record(SRC_MARKER, 1),
      record("A".repeat(64), 1),
      record("a".repeat(63), 1),
      record("a".repeat(65), 1),
      record(`${"a".repeat(64)}\n`, 1),
      record("b".repeat(64), -1),
      record("b".repeat(64), 1.5),
      record("b".repeat(64), 2 ** 60),
      record("b".repeat(64), "3"),
    ].join("\n");
    const lines: string[] = [];
    const reports: string[][] = [];
    const childEnvs: { cmd: string; reread: boolean; env: Record<string, string | undefined> }[] =
      [];
    const code = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 12, 6, 0, 0),
      env: {
        PATH: "/fake/bin:/usr/bin",
        HOME: "/fake/home",
        TMPDIR: "/fake/tmp",
        LANG: "C",
        LC_ALL: "C",
        FAKE_CRED_VAR: "fake-credential-value",
        UNRELATED_SETTING: "unrelated",
      },
      runCommand: async (cmd, args, opts) => {
        if (cmd === "pdftotext") {
          childEnvs.push({ cmd, reread: false, env: opts.env });
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          const reread = args.includes("--reread");
          childEnvs.push({ cmd: "ingest", reread, env: opts.env });
          return reread
            ? {
                exitCode: 0,
                signal: null,
                stdout: NOTHING_OUTDATED.stdout,
                stderr: "",
                timedOut: false,
              }
            : {
                exitCode: 1,
                signal: null,
                stdout,
                stderr: `fetch failed https://source.invalid/${SRC_MARKER}/booklet.pdf?x=1`,
                timedOut: false,
              };
        }
        if (cmd === "mock-report") reports.push(args);
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: (line) => lines.push(line),
    });

    expect(code).toBe(1);
    expect(reports).toHaveLength(1);
    const report = reports[0];
    const summary = report[report.indexOf("--summary") + 1];
    const details = report[report.indexOf("--details") + 1];
    expect(summary).toBe(
      `Nightly failed at ingest. See run log. re-read 0, 0 still outdated; 0 published, 0 held; 1,000,000 rows written today of 1,000,000. New booklets: ${goodHash} (1 problem).`,
    );
    expect(summary).not.toContain(SRC_MARKER);
    expect(isAbsolute(details)).toBe(true);
    expect(report.filter((a) => a === "--details")).toHaveLength(1);
    const logText = readFileSync(details, "utf8");
    expect(logText).toContain(SRC_MARKER);
    expect(lines.filter((l) => l.startsWith("failed"))).toEqual([
      `failed at ingest log=${details}`,
    ]);

    // Pass environments: only the allowlisted runner variables plus the ingest settings.
    const passes = childEnvs.filter((c) => c.cmd === "ingest");
    expect(passes.map((p) => p.reread)).toEqual([true, false]);
    for (const pass of passes) {
      expect(Object.keys(pass.env).sort()).toEqual(
        ["HOME", "INGEST_TOKEN", "LANG", "LC_ALL", "PATH", "TMPDIR"].sort(),
      );
      expect(pass.env.PATH).toBe("/fake/bin:/usr/bin");
      expect(pass.env.INGEST_TOKEN).toBe("local-test-token-secret");
      expect(pass.env.INGEST_API_URL).toBeUndefined();
    }
    const poppler = childEnvs.find((c) => c.cmd === "pdftotext");
    expect(poppler?.env).toEqual({ PATH: "/fake/bin:/usr/bin" });

    a1.normal = report[report.indexOf("--outcome") + 1];
    a1.sourceInSummary = String(summary.includes(SRC_MARKER) ? 1 : 0);
    a1.sourceInLog = String(logText.includes(SRC_MARKER) ? 1 : 0);
    a1.detail = details === report[report.length - 1] && isAbsolute(details) ? "path" : "other";
    a1.foreground = lines.includes(`failed at ingest log=${details}`) ? "fixed" : "other";
    a1.passEnvKeys = Object.keys(passes[1].env).sort().join(",");
    a1.popplerEnvKeys = Object.keys(poppler?.env ?? {}).join(",");
    a1.localApiUrl = passes[1].env.INGEST_API_URL === undefined ? "absent" : "present";
    a1.localSummaryHashes = String(summary.match(HEX_64)?.length ?? 0);
  });

  test("production passes get INGEST_API_URL, a PATH-only Poppler check, and no ambient credentials", async () => {
    const prodHome = join(tempRoot, "prod-home");
    await mkdir(prodHome, { recursive: true, mode: 0o700 });
    await writeProdConfig(prodHome);
    const childEnvs: { cmd: string; env: Record<string, string | undefined> }[] = [];
    const code = await runNightly([], {
      homeDir: prodHome,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 12, 6, 0, 0),
      // No PATH, TMPDIR or LC_ALL: the child gets none, and Poppler's check falls back.
      env: { HOME: "/fake/home", LANG: "C", FAKE_CRED_VAR: "fake-credential-value" },
      readKeychainSecret: async (itemName) => {
        if (itemName === KEYCHAIN_ACCESS_CLIENT_ID || itemName === KEYCHAIN_ACCESS_CLIENT_SECRET) {
          throw new KeychainItemNotFoundError(itemName);
        }
        return itemName === KEYCHAIN_HC_URL
          ? "https://hc.invalid/ping-id"
          : "fake-ingest-credential";
      },
      http: {
        fetch: async (resource, init) => fakeApiReply(new Request(resource, init).url),
        retryDelaysMs: [],
      },
      runCommand: async (cmd, args, opts) => {
        if (cmd === "pdftotext") {
          childEnvs.push({ cmd, env: opts.env });
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          childEnvs.push({ cmd: "ingest", env: opts.env });
          return {
            exitCode: 0,
            signal: null,
            stdout: ingestSummaryLine({ skipped: 1 }),
            stderr: "",
            timedOut: false,
          };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });
    expect(code).toBe(0);
    const passes = childEnvs.filter((c) => c.cmd === "ingest");
    expect(passes).toHaveLength(2);
    for (const pass of passes) {
      expect(Object.keys(pass.env).sort()).toEqual(
        ["HOME", "INGEST_API_URL", "INGEST_TOKEN", "LANG"].sort(),
      );
      expect(pass.env.INGEST_API_URL).toBe(PRODUCTION_API_URL);
    }
    expect(childEnvs.find((c) => c.cmd === "pdftotext")?.env).toEqual({ PATH: "/usr/bin:/bin" });
    a1.productionApiUrl = "set";
    a1.popplerDefaultPath = "usr-bin:bin";
  });

  // Made-up Cloudflare Access service-token values; the checks record and print a hash prefix only.
  const ACCESS_ID = "test-access-id-0001";
  const ACCESS_SECRET = "test-access-secret-0001";
  const accessHash = (value: string | null | undefined): string =>
    value === null || value === undefined
      ? "absent"
      : new Bun.CryptoHasher("sha256").update(value).digest("hex").slice(0, 12);

  /**
   * One production run on the fake runner of the production test above. `keychain` maps an item
   * name to its value, or to `absent` (`KeychainItemNotFoundError`); omit it to use the default
   * `security` reader through `security`. Records each fetch (header names and hash prefixes only),
   * each ingest pass's environment, the report and the run log.
   */
  async function runProductionAccess(input: {
    home: string;
    keychain?: Record<string, string | "absent">;
    security?: (itemName: string) => { exitCode: number; stdout: string };
    health?: () => Response;
    deps?: Partial<NightlyDeps>;
  }) {
    await mkdir(input.home, { recursive: true, mode: 0o700 });
    await writeProdConfig(input.home);
    const fetches: {
      url: string;
      method: string;
      headerNames: string[];
      idHash: string;
      secretHash: string;
      bearerHash: string;
    }[] = [];
    const passes: Record<string, string | undefined>[] = [];
    const reports: string[][] = [];
    const securityCalls: string[] = [];
    const keychain = input.keychain;
    const code = await runNightly([], {
      homeDir: input.home,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 12, 6, 0, 0),
      env: { HOME: "/fake/home", LANG: "C" },
      ...(keychain
        ? {
            readKeychainSecret: async (itemName: string) => {
              const value = keychain[itemName];
              if (value === undefined || value === "absent") {
                throw new KeychainItemNotFoundError(itemName);
              }
              return value;
            },
          }
        : {}),
      http: {
        retryDelaysMs: [],
        fetch: async (resource, init) => {
          const req = new Request(resource, init);
          fetches.push({
            url: req.url,
            method: req.method,
            bearerHash: accessHash(req.headers.get("authorization")?.replace(/^Bearer /, "")),
            headerNames: [...req.headers.keys()].map((name) => name.toLowerCase()),
            idHash: accessHash(req.headers.get("cf-access-client-id")),
            secretHash: accessHash(req.headers.get("cf-access-client-secret")),
          });
          if (new URL(req.url).pathname === "/api/health" && input.health) return input.health();
          return fakeApiReply(req.url);
        },
      },
      runCommand: async (cmd, args, opts) => {
        if (cmd === "security" && input.security) {
          const itemName = args[args.indexOf("-s") + 1];
          securityCalls.push(itemName);
          const answer = input.security(itemName);
          return { ...answer, signal: null, stderr: "", timedOut: false };
        }
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          passes.push(opts.env);
          return {
            exitCode: 0,
            signal: null,
            stdout: ingestSummaryLine({ skipped: 1 }),
            stderr: "",
            timedOut: false,
          };
        }
        if (cmd === process.execPath && args[0] === REPORTER_SCRIPT_PATH) reports.push(args);
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
      ...input.deps,
    });
    expect(reports).toHaveLength(1);
    const report = reports[0];
    const health = fetches.filter((f) => new URL(f.url).pathname === "/api/health");
    return {
      code,
      fetches,
      health,
      passes,
      securityCalls,
      summary: report[report.indexOf("--summary") + 1],
      outcome: report[report.indexOf("--outcome") + 1],
      logText: readFileSync(report[report.indexOf("--details") + 1], "utf8"),
    };
  }

  /** A production run whose fake Worker answers the publish step with `reply`. */
  async function runWithPublishReply(
    name: string,
    reply: (init?: RequestInit) => Response,
    retries: Pick<HttpRetryOptions, "retryDelaysMs" | "sleep"> = { retryDelaysMs: [] },
  ) {
    const hcPaths: string[] = [];
    const run = await runProductionAccess({
      home: join(tempRoot, name),
      keychain: {
        [KEYCHAIN_INGEST_TOKEN]: "fake-ingest-credential",
        [KEYCHAIN_HC_URL]: "https://hc.invalid/ping-id",
      },
      deps: {
        http: {
          ...retries,
          fetch: async (resource, init) => {
            const url = new URL(new Request(resource, init).url);
            if (url.pathname === PUBLISH_PATH) return reply(init);
            if (url.hostname === "hc.invalid") {
              hcPaths.push(url.pathname);
              return new Response("ok");
            }
            return Response.json({ ok: true });
          },
        },
      },
    });
    return { ...run, hcPaths };
  }

  const HELD_SLUG = "e".repeat(64);

  test("the report names how many meets were published and held", async () => {
    const run = await runWithPublishReply("publish-counts", () =>
      Response.json({
        published: 2,
        held: 3,
        outOfScope: 40,
        outOfScopeReasons: { "starts before 2026-08-15": 38, "no start date": 2 },
        reasons: { noVenue: 2, clubOnlyHere: 1 },
        heldMeets: [
          { slug: HELD_SLUG, name: "Coupe Fictive", reasons: ["noVenue", "clubOnlyHere"] },
        ],
      }),
    );
    expect(run.code).toBe(0);
    expect(run.summary).toContain(
      "2 published, 3 held (noVenue 2, clubOnlyHere 1); 40 left alone (starts before 2026-08-15 38, no start date 2)",
    );
    expect(run.outcome).toBe("update");
    expect(run.hcPaths).toEqual(["/ping-id/start", "/ping-id"]);
    expect(run.logText).toContain("Publish: 2 published, 3 held (noVenue 2, clubOnlyHere 1)");
    expect(run.logText).toContain(`Held ${HELD_SLUG} (Coupe Fictive): noVenue, clubOnlyHere`);
    expect(run.logText).toContain(
      "Left alone: 40 left alone (starts before 2026-08-15 38, no start date 2)",
    );
    console.log(`CHECK A1 report summary="${run.summary}"`);
    console.log(
      `CHECK A5 publish summary="${run.summary}" outcome=${run.outcome} healthchecks=${run.hcPaths.join(",")}`,
    );
  });

  test("the report says how many fall 2026 meets were already published", async () => {
    const run = await runWithPublishReply("publish-already", () =>
      Response.json({
        published: 2,
        held: 3,
        outOfScope: 40,
        alreadyPublished: 2,
        outOfScopeReasons: { "starts before 2026-08-15": 38, "no start date": 2 },
        reasons: { noVenue: 2, clubOnlyHere: 1 },
        heldMeets: [
          { slug: HELD_SLUG, name: "Coupe Fictive", reasons: ["noVenue", "clubOnlyHere"] },
        ],
      }),
    );
    expect(run.code).toBe(0);
    expect(run.summary).toContain(
      "2 published, 3 held (noVenue 2, clubOnlyHere 1); 2 fall 2026 meets already published; 40 left alone (starts before 2026-08-15 38, no start date 2)",
    );
    expect(run.logText).toContain(
      "Publish: 2 published, 3 held (noVenue 2, clubOnlyHere 1); 2 fall 2026 meets already published",
    );
    console.log(`CHECK A2 report summary="${run.summary}"`);
  });

  test("the log names each published meet, and a retried publish call keeps its name", async () => {
    const bodies: string[] = [];
    const run = await runWithPublishReply(
      "publish-names",
      (init) => {
        bodies.push(String(init?.body));
        if (bodies.length === 1) return new Response("lost", { status: 500 });
        return Response.json({
          ...EMPTY_PUBLISH_REPLY,
          published: 1,
          publishedMeets: [{ slug: HELD_SLUG, name: "Coupe Fictive" }],
        });
      },
      { sleep: async () => {} },
    );
    expect(run.code).toBe(0);
    expect(run.logText).toContain(`Published ${HELD_SLUG} (Coupe Fictive)`);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(JSON.parse(bodies[0]).run).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("a refused publish call says why in the log", async () => {
    const run = await runWithPublishReply("publish-refused", () =>
      Response.json({ error: "run must be a UUID" }, { status: 400 }),
    );
    expect(run.code).toBe(1);
    expect(run.logText).toContain("run must be a UUID");
  });

  test("the log gives the stored-row counts, and calls them unverified without them", async () => {
    const counted = await runWithPublishReply("publish-stored-rows", () =>
      Response.json({
        ...EMPTY_PUBLISH_REPLY,
        storedRows: { ownerHidden: 12, hiddenPublic: 1, splitRecords: 30, splitSexMismatch: 2 },
      }),
    );
    expect(counted.logText).toContain(
      "Stored rows: 1 public of 12 meets a person unpublished; 2 with a stored sex unlike their results of 30 province-split records",
    );

    const unread = await runWithPublishReply("publish-stored-rows-unread", () =>
      Response.json({ ...EMPTY_PUBLISH_REPLY, storedRows: null }),
    );
    expect(unread.code).toBe(0);
    expect(unread.logText).toContain("Stored rows: unverified");
  });

  test("held meets do not fail the run", async () => {
    const run = await runWithPublishReply("publish-held-only", () =>
      Response.json({
        published: 0,
        held: 1,
        outOfScope: 0,
        outOfScopeReasons: {},
        reasons: { noVenue: 1 },
        heldMeets: [{ slug: HELD_SLUG, name: "Coupe Fictive", reasons: ["noVenue"] }],
      }),
    );
    expect(run.code).toBe(0);
    expect(run.outcome).toBe("ok");
    expect(run.summary).toContain("0 published, 1 held (noVenue 1)");
    expect(run.hcPaths).toEqual(["/ping-id/start", "/ping-id"]);
    console.log(
      `CHECK A5 held only outcome=${run.outcome} exit=${run.code} healthchecks=${run.hcPaths.join(",")}`,
    );
  });

  test("a refused publish call is retried no sooner than after 10, 20 and 40 seconds", async () => {
    const waits: number[] = [];
    const run = await runWithPublishReply(
      "publish-retries",
      () => new Response("overloaded", { status: 500 }),
      {
        sleep: async (ms) => {
          waits.push(ms);
        },
      },
    );
    expect(run.code).toBe(1);
    expect(waits).toEqual([10_000, 20_000, 40_000]);
  });

  test("a failed publish call fails the run", async () => {
    const replies: Record<string, () => Response> = {
      "HTTP 500": () => new Response("boom", { status: 500 }),
      "missing counts": () => Response.json({ ok: true }),
      "negative count": () =>
        Response.json({
          published: -1,
          held: 0,
          outOfScope: 0,
          outOfScopeReasons: {},
          reasons: {},
          heldMeets: [],
        }),
      "negative alreadyPublished": () =>
        Response.json({
          published: 0,
          held: 0,
          outOfScope: 0,
          alreadyPublished: -1,
          outOfScopeReasons: {},
          reasons: {},
          heldMeets: [],
        }),
      "malformed outOfScopeReasons": () =>
        Response.json({
          published: 0,
          held: 0,
          outOfScope: 1,
          outOfScopeReasons: { a: -1 },
          reasons: {},
          heldMeets: [],
        }),
      "not JSON": () => new Response("<html>", { status: 200 }),
    };
    for (const [label, reply] of Object.entries(replies)) {
      const run = await runWithPublishReply(`publish-fail-${label.replaceAll(" ", "-")}`, reply);
      expect(run.code).toBe(1);
      expect(run.outcome).toBe("failed");
      expect(run.summary.startsWith("Nightly failed at publish.")).toBe(true);
      expect(run.hcPaths).toEqual(["/ping-id/start", "/ping-id/fail"]);
      console.log(
        `CHECK A5 publish ${label} exit=${run.code} summary="${run.summary}" healthchecks=${run.hcPaths.join(",")}`,
      );
    }
  });

  test("formatPublishCounts leaves out the reasons when nothing is held and shortens a long list", () => {
    const base = {
      published: 3,
      outOfScope: 0,
      alreadyPublished: 0,
      outOfScopeReasons: {},
      heldMeets: [],
    };
    expect(formatPublishCounts({ ...base, held: 0, reasons: {} })).toBe("3 published, 0 held");
    const counts = [
      formatPublishCounts({ ...base, held: 0, reasons: {}, alreadyPublished: 2 }),
      formatPublishCounts({ ...base, held: 2, reasons: { b: 2, a: 2 }, alreadyPublished: 1 }),
    ];
    console.log(`CHECK A2 formatPublishCounts already=${JSON.stringify(counts)}`);
    expect(counts).toEqual([
      "3 published, 0 held; 2 fall 2026 meets already published",
      "3 published, 2 held (a 2, b 2); 1 fall 2026 meet already published",
    ]);
    expect(formatPublishCounts({ ...base, held: 2, reasons: { b: 2, a: 2 } })).toBe(
      "3 published, 2 held (a 2, b 2)",
    );
    const long = { r1: 7, r2: 6, r3: 5, r4: 4, r5: 3, r6: 2, r7: 2 };
    expect(formatPublishCounts({ ...base, held: 9, reasons: long })).toBe(
      "3 published, 9 held (r1 7, r2 6, r3 5, r4 4, r5 3, +2 more)",
    );
  });

  test("formatLeftAlone names the reasons of the meets left alone and shortens a long list", () => {
    const base = { published: 0, held: 0, alreadyPublished: 0, reasons: {}, heldMeets: [] };
    const none = formatLeftAlone({ ...base, outOfScope: 0, outOfScopeReasons: {} });
    const noReasons = formatLeftAlone({ ...base, outOfScope: 4, outOfScopeReasons: {} });
    const long = { r1: 7, r2: 6, r3: 5, r4: 4, r5: 3, r6: 2, r7: 2 };
    const longText = formatLeftAlone({ ...base, outOfScope: 29, outOfScopeReasons: long });
    console.log(
      `CHECK A1 formatLeftAlone none=${JSON.stringify(none)} noReasons=${JSON.stringify(noReasons)} long=${JSON.stringify(longText)}`,
    );
    expect(none).toBeNull();
    expect(noReasons).toBe("4 left alone");
    expect(longText).toBe("29 left alone (r1 7, r2 6, r3 5, r4 4, r5 3, +2 more)");
  });

  const NOT_SET_LINE = "Cloudflare Access service token is not set";

  test("Access service token: both Keychain items set, the health wait sends both headers and both passes get the pair, never logged", async () => {
    const run = await runProductionAccess({
      home: join(tempRoot, "access-both"),
      keychain: {
        [KEYCHAIN_INGEST_TOKEN]: "fake-ingest-credential",
        [KEYCHAIN_HC_URL]: "https://hc.invalid/ping-id",
        [KEYCHAIN_ACCESS_CLIENT_ID]: ACCESS_ID,
        [KEYCHAIN_ACCESS_CLIENT_SECRET]: ACCESS_SECRET,
      },
    });
    expect(run.code).toBe(0);
    expect(run.health.length).toBeGreaterThan(0);
    for (const request of run.health) {
      expect(request.url).toBe(`${PRODUCTION_API_URL}/api/health`);
      expect(request.idHash).toBe(accessHash(ACCESS_ID));
      expect(request.secretHash).toBe(accessHash(ACCESS_SECRET));
    }
    const others = run.fetches.filter(
      (f) => new URL(f.url).pathname !== "/api/health" && new URL(f.url).pathname !== PUBLISH_PATH,
    );
    expect(others.length).toBeGreaterThan(0);
    for (const request of others) {
      expect(request.headerNames.filter((name) => name.startsWith("cf-access-client-"))).toEqual(
        [],
      );
    }
    // The publish request is an ingest call: it carries the same Access pair and the bearer token.
    const publishRequests = run.fetches.filter((f) => new URL(f.url).pathname === PUBLISH_PATH);
    expect(publishRequests).toHaveLength(1);
    expect(publishRequests[0].url).toBe(`${PRODUCTION_API_URL}${PUBLISH_PATH}`);
    expect(publishRequests[0].method).toBe("POST");
    expect(publishRequests[0].idHash).toBe(accessHash(ACCESS_ID));
    expect(publishRequests[0].secretHash).toBe(accessHash(ACCESS_SECRET));
    expect(publishRequests[0].bearerHash).toBe(accessHash("fake-ingest-credential"));
    expect(run.passes).toHaveLength(2);
    for (const env of run.passes) {
      expect(Object.keys(env).sort()).toEqual(
        [
          "CF_ACCESS_CLIENT_ID",
          "CF_ACCESS_CLIENT_SECRET",
          "HOME",
          "INGEST_API_URL",
          "INGEST_TOKEN",
          "LANG",
        ].sort(),
      );
      expect(accessHash(env.CF_ACCESS_CLIENT_ID)).toBe(accessHash(ACCESS_ID));
      expect(accessHash(env.CF_ACCESS_CLIENT_SECRET)).toBe(accessHash(ACCESS_SECRET));
    }
    expect(run.logText).not.toContain(ACCESS_ID);
    expect(run.logText).not.toContain(ACCESS_SECRET);
    expect(run.logText).not.toContain(NOT_SET_LINE);
    process.stdout.write(
      `CHECK A1 health requests=${run.health.length} url=${new URL(run.health[0].url).pathname} CF-Access-Client-Id sha256[:12]=${[...new Set(run.health.map((r) => r.idHash))].join(",")} CF-Access-Client-Secret sha256[:12]=${[...new Set(run.health.map((r) => r.secretHash))].join(",")} otherFetches=${others.length} otherCfAccessHeaders=${others.filter((r) => r.headerNames.some((name) => name.startsWith("cf-access-client-"))).length}\n`,
    );
    process.stdout.write(
      `CHECK A1 passes=${run.passes.length} envKeys=${Object.keys(run.passes[0]).sort().join(",")} CF_ACCESS_CLIENT_ID sha256[:12]=${[...new Set(run.passes.map((env) => accessHash(env.CF_ACCESS_CLIENT_ID)))].join(",")} CF_ACCESS_CLIENT_SECRET sha256[:12]=${[...new Set(run.passes.map((env) => accessHash(env.CF_ACCESS_CLIENT_SECRET)))].join(",")}\n`,
    );
    process.stdout.write(
      `CHECK A6 nightly log idInLog=${run.logText.includes(ACCESS_ID)} secretInLog=${run.logText.includes(ACCESS_SECRET)} exit=${run.code}\n`,
    );
  });

  test("Access service token: neither Keychain item set, the run goes on without headers and logs one line", async () => {
    const run = await runProductionAccess({
      home: join(tempRoot, "access-neither"),
      keychain: {
        [KEYCHAIN_INGEST_TOKEN]: "fake-ingest-credential",
        [KEYCHAIN_HC_URL]: "https://hc.invalid/ping-id",
      },
    });
    expect(run.code).toBe(0);
    expect(run.health.length).toBeGreaterThan(0);
    for (const request of run.fetches) {
      expect(request.headerNames.filter((name) => name.startsWith("cf-access-client-"))).toEqual(
        [],
      );
    }
    expect(run.passes).toHaveLength(2);
    const passAccessKeys = run.passes.map((env) =>
      Object.keys(env).filter((key) => key.startsWith("CF_ACCESS_")),
    );
    expect(passAccessKeys).toEqual([[], []]);
    const notSetLines = run.logText.split("\n").filter((line) => line.includes(NOT_SET_LINE));
    expect(notSetLines).toHaveLength(1);
    process.stdout.write(
      `CHECK A2 nightly exit=${run.code} healthRequests=${run.health.length} cfAccessHeaders=${run.fetches.filter((r) => r.headerNames.some((name) => name.startsWith("cf-access-client-"))).length} passEnvAccessKeys=${passAccessKeys.map((keys) => keys.length).join(",")} notSetLines=${notSetLines.length}\n`,
    );
    process.stdout.write(
      `CHECK A2 nightly log line="${notSetLines[0].replace(/^.*?(Cloudflare Access)/, "$1")}"\n`,
    );
  });

  test("Access service token: only the id set, the run stops at secrets before any request, naming the secret item", async () => {
    const run = await runProductionAccess({
      home: join(tempRoot, "access-half"),
      keychain: {
        [KEYCHAIN_INGEST_TOKEN]: "fake-ingest-credential",
        [KEYCHAIN_HC_URL]: "https://hc.invalid/ping-id",
        [KEYCHAIN_ACCESS_CLIENT_ID]: ACCESS_ID,
      },
    });
    expect(run.code).toBe(1);
    expect(run.summary).toBe("Nightly failed at secrets. See run log.");
    expect(run.logText).toContain(KEYCHAIN_ACCESS_CLIENT_SECRET);
    expect(run.logText).not.toContain(ACCESS_ID);
    expect(run.health).toEqual([]);
    expect(run.passes).toEqual([]);
    const apiFetches = run.fetches.filter((f) => f.url.startsWith(PRODUCTION_API_URL));
    expect(apiFetches).toEqual([]);
    const missingLine =
      run.logText.split("\n").find((line) => line.includes("is missing while")) ?? "missing";
    process.stdout.write(
      `CHECK A3 stage=secrets exit=${run.code} summary="${run.summary}" names=${missingLine.includes(KEYCHAIN_ACCESS_CLIENT_SECRET) ? KEYCHAIN_ACCESS_CLIENT_SECRET : "none"} idInLog=${run.logText.includes(ACCESS_ID)} apiRequests=${apiFetches.length} healthRequests=${run.health.length} ingestPasses=${run.passes.length} otherFetches=${run.fetches.map((f) => new URL(f.url).host + new URL(f.url).pathname.replace(/\/ping-id/, "/<hc>")).join(",") || "none"}\n`,
    );
    process.stdout.write(
      `CHECK A3 log line="${missingLine.replace(/^.*?(Keychain item)/, "$1")}"\n`,
    );
  });

  test("Access service token: a 403 from Access at the health wait fails the run at health with the refusal wording", async () => {
    const run = await runProductionAccess({
      home: join(tempRoot, "access-403"),
      keychain: {
        [KEYCHAIN_INGEST_TOKEN]: "fake-ingest-credential",
        [KEYCHAIN_HC_URL]: "https://hc.invalid/ping-id",
        [KEYCHAIN_ACCESS_CLIENT_ID]: ACCESS_ID,
        [KEYCHAIN_ACCESS_CLIENT_SECRET]: ACCESS_SECRET,
      },
      health: () => new Response("Forbidden", { status: 403 }),
      deps: { healthTimeoutMs: 2000, healthPollIntervalMs: 1000, sleep: async () => {} },
    });
    expect(run.code).toBe(1);
    expect(run.summary).toContain("Nightly failed at health.");
    expect(run.logText).toContain("Cloudflare Access refused");
    expect(run.logText).toContain("service token is missing, wrong or expired");
    expect(run.logText).not.toContain(ACCESS_ID);
    expect(run.logText).not.toContain(ACCESS_SECRET);
    expect(run.passes).toEqual([]);
    const failLine =
      run.logText.split("\n").find((line) => line.includes("Worker health check failed")) ??
      "missing";
    process.stdout.write(
      `CHECK A5 health 403 exit=${run.code} summary="${run.summary}" healthRequests=${run.health.length} ingestPasses=${run.passes.length}\n`,
    );
    process.stdout.write(
      `CHECK A5 health log line="${failLine.replace(/^.*?(Worker health check failed)/, "$1")}"\n`,
    );
  });

  test("Access service token: the default Keychain reader counts security exit 44 as absent and stops on any other failure", async () => {
    const present: Record<string, string> = {
      [KEYCHAIN_INGEST_TOKEN]: "fake-ingest-credential",
      [KEYCHAIN_HC_URL]: "https://hc.invalid/ping-id",
    };
    const absent = await runProductionAccess({
      home: join(tempRoot, "access-exit-44"),
      security: (itemName) =>
        itemName in present
          ? { exitCode: 0, stdout: `${present[itemName]}\n` }
          : { exitCode: 44, stdout: "" },
    });
    expect(absent.securityCalls).toEqual([
      KEYCHAIN_INGEST_TOKEN,
      KEYCHAIN_HC_URL,
      KEYCHAIN_ACCESS_CLIENT_ID,
      KEYCHAIN_ACCESS_CLIENT_SECRET,
    ]);
    expect(absent.code).toBe(0);
    expect(absent.logText.split("\n").filter((line) => line.includes(NOT_SET_LINE))).toHaveLength(
      1,
    );

    const failed = await runProductionAccess({
      home: join(tempRoot, "access-exit-1"),
      security: (itemName) =>
        itemName in present
          ? { exitCode: 0, stdout: `${present[itemName]}\n` }
          : itemName === KEYCHAIN_ACCESS_CLIENT_ID
            ? { exitCode: 1, stdout: "" }
            : { exitCode: 44, stdout: "" },
    });
    expect(failed.code).toBe(1);
    expect(failed.summary).toBe("Nightly failed at secrets. See run log.");
    expect(failed.logText).toContain(`Missing Keychain item "${KEYCHAIN_ACCESS_CLIENT_ID}"`);
    expect(failed.health).toEqual([]);
    expect(failed.passes).toEqual([]);
    process.stdout.write(
      `CHECK A3 security exit44 items=${absent.securityCalls.join(",")} exit=${absent.code} notSetLines=${absent.logText.split("\n").filter((line) => line.includes(NOT_SET_LINE)).length}\n`,
    );
    process.stdout.write(
      `CHECK A3 security exit1 on=${KEYCHAIN_ACCESS_CLIENT_ID} exit=${failed.code} summary="${failed.summary}" names=${failed.logText.includes(`"${KEYCHAIN_ACCESS_CLIENT_ID}"`) ? KEYCHAIN_ACCESS_CLIENT_ID : "none"} healthRequests=${failed.health.length} ingestPasses=${failed.passes.length}\n`,
    );
  });

  test("a final-state failure corrects the earlier report with fixed wording and the log path only", async () => {
    const stateHome = join(tempRoot, "a1-state-home");
    server = healthServer();
    await writeLocalConfig(stateHome, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/a1-state`,
      reportCommand: ["mock-report"],
    });
    const statePath = join(stateHome, ".config", "diveten-nightly", "state.json");
    const corrGoodHash = "d".repeat(64);
    const corrRecord = (sha256: unknown, problems: unknown) =>
      JSON.stringify({ kind: "booklet", sha256, problems });
    const corrStdout = [
      corrRecord(corrGoodHash, 1),
      corrRecord(`${SRC_MARKER}${"0".repeat(64)}`.slice(0, 64), 2),
      corrRecord(SRC_MARKER, 1),
      corrRecord("b".repeat(64), "3"),
    ].join("\n");
    const reports: string[][] = [];
    const lines: string[] = [];
    const code = await runNightly(["--local"], {
      homeDir: stateHome,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 12, 6, 0, 0),
      stdout: (line) => lines.push(line),
      runCommand: async (cmd, args) => {
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return {
            exitCode: 0,
            signal: null,
            stdout: `${corrStdout}\n${ingestSummaryLine({ skipped: 1 })}`,
            stderr: `fetch failed https://source.invalid/${SRC_MARKER}/booklet.pdf?x=1`,
            timedOut: false,
          };
        }
        if (cmd === "mock-report") {
          reports.push(args);
          // The first report completes, then state.json is replaced by a directory.
          if (reports.length === 1) {
            if (existsSync(statePath)) unlinkSync(statePath);
            mkdirSync(statePath);
          }
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
    });
    expect(code).toBe(1);
    expect(reports).toHaveLength(2);
    const correction = reports[1];
    const summary = correction[correction.indexOf("--summary") + 1];
    const details = correction[correction.indexOf("--details") + 1];
    expect(correction[correction.indexOf("--outcome") + 1]).toBe("failed");
    expect(summary).toStartWith("Nightly failed at state. See run log.");
    expect(summary).not.toContain(statePath);
    expect(summary).not.toContain("EISDIR");
    expect(isAbsolute(details)).toBe(true);
    const logText = readFileSync(details, "utf8");
    expect(logText).toContain("Failed to persist final state:");
    expect(logText).toContain(SRC_MARKER);
    const firstReport = reports[0];
    const firstSummary = firstReport[firstReport.indexOf("--summary") + 1];
    expect(firstSummary).not.toContain(SRC_MARKER);
    expect(summary).not.toContain(SRC_MARKER);
    expect(summary).toContain(corrGoodHash);
    expect(lines.filter((l) => l.startsWith("failed"))).toEqual([`failed at state log=${details}`]);
    a1.correction = correction[correction.indexOf("--outcome") + 1];
    a1.corrSourceInSummary = String(summary.includes(SRC_MARKER) ? 1 : 0);
    a1.corrFirstSourceInSummary = String(firstSummary.includes(SRC_MARKER) ? 1 : 0);
    a1.corrSourceInLog = String(logText.includes(SRC_MARKER) ? 1 : 0);
    a1.corrValidHash = summary.includes(corrGoodHash) ? "kept" : "dropped";
  });

  test("the report formatter keeps valid counts, bounds hashes, drops invalid data and names a known stage", () => {
    const base: IngestSummary = {
      ingested: 1,
      skipped: 2,
      unsupported: 3,
      deferred: 4,
      failed: 0,
      candidatesInserted: 5,
      rowsWritten: 0,
    };
    const hashA = "a".repeat(64);

    // Unknown, absent and spoofed stages become `runner`; every listed stage is kept.
    expect(reportStage(undefined)).toBe("runner");
    expect(reportStage(`ingest ${SRC_MARKER}`)).toBe("runner");
    expect(reportStage("constructor")).toBe("runner");
    for (const stage of [
      "secrets",
      "git-fetch",
      "poppler",
      "reread",
      "ingest",
      "state",
      "cleanup",
    ]) {
      expect(reportStage(stage)).toBe(stage);
    }
    for (const stage of [undefined, "unknown-stage", `x ${SRC_MARKER}`]) {
      const failed = formatReportOutcomeAndSummary({
        summary: null,
        booklets: [],
        stageError: { stage },
      });
      expect(failed).toEqual({
        outcome: "failed",
        summaryText: "Nightly failed at runner. See run log.",
      });
    }

    // Good result: counts, order and punctuation.
    const good = formatReportOutcomeAndSummary({
      summary: base,
      booklets: [{ sha256: hashA, problems: 1 }],
    });
    expect(good.outcome).toBe("update");
    expect(good.summaryText).toBe(
      `1 stored; 2 skipped; 3 unsupported; 4 deferred; 0 failed; 5 candidate pairs added. New booklets: ${hashA} (1 problem).`,
    );
    expect(
      formatReportOutcomeAndSummary({ summary: base, booklets: [{ sha256: hashA, problems: 2 }] })
        .summaryText,
    ).toContain("(2 problems)");

    // 33 valid records among invalid ones: 32 complete hashes, then `; 1 more.`
    const valid = Array.from({ length: 33 }, (_, i) => ({
      sha256: i.toString(16).padStart(64, "0"),
      problems: i,
    }));
    const invalid = [
      { sha256: "G".repeat(64), problems: 1 },
      { sha256: "a".repeat(63), problems: 1 },
      { sha256: `${"a".repeat(64)}\n`, problems: 1 },
      { sha256: "b".repeat(64), problems: -1 },
      { sha256: "b".repeat(64), problems: Number.NaN },
      { sha256: "b".repeat(64), problems: 2 ** 60 },
    ];
    const mixed = [
      ...invalid.slice(0, 3),
      ...valid.slice(0, 20),
      ...invalid.slice(3),
      ...valid.slice(20),
    ];
    const capped = formatReportOutcomeAndSummary({ summary: base, booklets: mixed });
    const hashes = capped.summaryText.match(HEX_64) ?? [];
    expect(hashes).toEqual(valid.slice(0, 32).map((v) => v.sha256));
    expect(capped.summaryText).toEndWith("; 1 more.");
    expect(capped.summaryText).toContain(`${valid[0].sha256} (0 problems), `);
    expect(capped.summaryText).toContain(`${valid[1].sha256} (1 problem), `);
    expect(
      formatReportOutcomeAndSummary({ summary: base, booklets: valid.slice(0, 32) }).summaryText,
    ).not.toContain("more");

    // Bypassing the parser: invalid counts are dropped, unsafe aggregates are left out.
    const badSummary = { ...base, rowsWritten: 2 ** 60 };
    expect(formatReportOutcomeAndSummary({ summary: badSummary, booklets: [] })).toEqual({
      outcome: "failed",
      summaryText: "Nightly failed at ingest: missing or malformed final summary.",
    });
    const reread = { ...base, ingested: 7, deferred: Number.MAX_SAFE_INTEGER, failed: 1 };
    const unsafeOutdated = formatReportOutcomeAndSummary({
      summary: base,
      reread,
      rowsWrittenToday: -5,
      booklets: [],
    });
    expect(unsafeOutdated.summaryText).toBe(
      "Nightly failed: 1 stored; 2 skipped; 3 unsupported; 4 deferred; 0 failed; 5 candidate pairs added; re-read 7, 1 failed.",
    );
    expect(unsafeOutdated.outcome).toBe("failed");
    const unsafeWorker = formatReportOutcomeAndSummary({
      summary: {
        ...base,
        workerBudgetRefused: true,
        workerDeferredBooklets: Number.MAX_SAFE_INTEGER,
      },
      reread: { ...base, workerDeferredBooklets: 1 },
      rowsWrittenToday: 1.5,
      booklets: [],
    });
    expect(unsafeWorker.summaryText).toContain("; Worker daily write limit reached.");
    expect(unsafeWorker.summaryText).not.toContain("booklets deferred");
    expect(unsafeWorker.summaryText).not.toContain("rows written today");
    const safeWorker = formatReportOutcomeAndSummary({
      summary: { ...base, workerBudgetRefused: true, workerDeferredBooklets: 2 },
      rowsWrittenToday: 1234,
      booklets: [],
    });
    expect(safeWorker.summaryText).toContain(
      "1,234 rows written today of 1,000,000; Worker daily write limit reached; 2 booklets deferred.",
    );
    expect(
      formatReportOutcomeAndSummary({ summary: null, booklets: [{ sha256: hashA, problems: 1 }] })
        .summaryText,
    ).toBe(
      `Nightly failed at ingest: missing or malformed final summary. New booklets: ${hashA} (1 problem).`,
    );
    const countOnlyFailure = formatReportOutcomeAndSummary({
      summary: { ...base, failed: 2 },
      booklets: [],
    });
    expect(countOnlyFailure.summaryText).toBe(
      "Nightly failed: 1 stored; 2 skipped; 3 unsupported; 4 deferred; 2 failed; 5 candidate pairs added.",
    );

    // The parser rejects the same bad data.
    const parsed = parseIngestStdout(
      [
        JSON.stringify({ kind: "booklet", sha256: hashA, problems: 3 }),
        JSON.stringify({ kind: "booklet", sha256: "A".repeat(64), problems: 1 }),
        JSON.stringify({ kind: "booklet", sha256: `${hashA}\n`, problems: 1 }),
        JSON.stringify({ kind: "booklet", sha256: hashA, problems: 2 ** 60 }),
        ingestSummaryLine({}),
      ].join("\n"),
    );
    expect(parsed.booklets).toEqual([{ sha256: hashA, problems: 3 }]);
    expect(parsed.summary).not.toBeNull();
    for (const key of ["ingested", "rowsWritten", "workerDeferredBooklets"]) {
      const withBadCount = parseIngestStdout(
        JSON.stringify({ ...JSON.parse(ingestSummaryLine({})), [key]: 2 ** 60 }),
      );
      expect(withBadCount.summary).toBeNull();
    }

    a1.success = good.outcome;
    a1.counts = good.summaryText.startsWith(
      "1 stored; 2 skipped; 3 unsupported; 4 deferred; 0 failed; 5 candidate pairs added.",
    )
      ? "kept"
      : "changed";
    a1.hashes = String(hashes.length);
    a1.more = capped.summaryText.endsWith("; 1 more.") ? "1" : "0";
    console.log(
      `CHECK A1 normal=${a1.normal} correction=${a1.correction} sourceInSummary=${a1.sourceInSummary} ` +
        `sourceInLog=${a1.sourceInLog} detail=${a1.detail} success=${a1.success} counts=${a1.counts} ` +
        `hashes=${a1.hashes} more=${a1.more} foreground=${a1.foreground}`,
    );
    console.log(
      `CHECK A1 correction sourceInSummary=${a1.corrSourceInSummary} firstSourceInSummary=${a1.corrFirstSourceInSummary} ` +
        `sourceInLog=${a1.corrSourceInLog} validHash=${a1.corrValidHash}`,
    );
    console.log(
      `CHECK A1 env passKeys=${a1.passEnvKeys} popplerKeys=${a1.popplerEnvKeys} localApiUrl=${a1.localApiUrl} ` +
        `productionApiUrl=${a1.productionApiUrl} popplerDefaultPath=${a1.popplerDefaultPath}`,
    );
  });

  test("the report names booklets that are not a PDF and fails a pass only above 10% of its booklets", () => {
    const counts = (over: Partial<IngestSummary>): IngestSummary => ({
      ingested: 0,
      skipped: 0,
      unsupported: 0,
      deferred: 0,
      failed: 0,
      candidatesInserted: 0,
      rowsWritten: 0,
      ...over,
    });
    const atBound = formatReportOutcomeAndSummary({
      summary: counts({ skipped: 9, notPdf: 1 }),
      booklets: [],
    });
    expect(atBound).toEqual({
      outcome: "ok",
      summaryText:
        "0 stored; 9 skipped; 0 unsupported; 1 not a PDF; 0 deferred; 0 failed; 0 candidate pairs added.",
    });
    const over = formatReportOutcomeAndSummary({
      summary: counts({ skipped: 8, notPdf: 1 }),
      booklets: [],
    });
    expect(over).toEqual({
      outcome: "failed",
      summaryText:
        "Nightly failed: 0 stored; 8 skipped; 0 unsupported; 1 not a PDF; 0 deferred; 0 failed; 0 candidate pairs added.",
    });
    expect(
      formatReportOutcomeAndSummary({
        summary: counts({ skipped: 300, notPdf: 1 }),
        booklets: [],
      }).outcome,
    ).toBe("ok");
    expect(
      formatReportOutcomeAndSummary({ summary: counts({ skipped: 9 }), booklets: [] }).summaryText,
    ).toBe("0 stored; 9 skipped; 0 unsupported; 0 deferred; 0 failed; 0 candidate pairs added.");
    expect(parseIngestStdout(ingestSummaryLine({ skipped: 9, notPdf: 1 })).summary?.notPdf).toBe(1);
    expect(parseIngestStdout(ingestSummaryLine({ skipped: 9 })).summary?.notPdf).toBe(0);
    expect(parseIngestStdout(ingestSummaryLine({ notPdf: -1 })).summary).toBeNull();
    console.log(
      `CHECK NOTPDF-REPORT tenPercent=${atBound.outcome} overTenPercent=${over.outcome} words=${atBound.summaryText}`,
    );
  });

  test("dirty checkout is refused without fetch, checkout, install, or ingest", async () => {
    await writeLocalConfig(homeDir);
    const reports: string[][] = [];
    const commands: string[] = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        return new Response("ok", { status: 200 });
      },
    });
    await writeLocalConfig(homeDir, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/dirty-check`,
      reportCommand: ["mock-report"],
    });

    const code = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 11, 5, 10, 0),
      runCommand: async (cmd, args) => {
        commands.push(`${cmd} ${args.join(" ")}`);
        if (cmd === "git" && args[0] === "status") {
          return {
            exitCode: 0,
            signal: null,
            stdout: " M package.json\n",
            stderr: "",
            timedOut: false,
          };
        }
        if (cmd === "mock-report") {
          reports.push(args);
          return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });

    expect(code).toBe(1);
    expect(commands).toEqual(["git status --porcelain", expect.stringContaining("mock-report")]);
    expect(reports).toHaveLength(1);
    const outcomeIdx = reports[0].indexOf("--outcome");
    expect(reports[0][outcomeIdx + 1]).toBe("failed");
    const summaryIdx = reports[0].indexOf("--summary");
    expect(reports[0][summaryIdx + 1]).toContain("git-status");
  });

  test("poppler mismatch reports observed and required versions, and patch differences pass", async () => {
    expect(parsePopplerVersion("pdftotext version 26.10.2")).toEqual({
      majorMinor: "26.10",
      full: "26.10.2",
    });

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        return new Response("ok", { status: 200 });
      },
    });
    await writeLocalConfig(homeDir, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/poppler`,
      reportCommand: ["mock-report"],
    });

    const reports: string[][] = [];
    const commands: string[] = [];
    const failCode = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 11, 5, 0, 0),
      runCommand: async (cmd, args) => {
        commands.push(`${cmd} ${args.join(" ")}`);
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.01.4\n",
            timedOut: false,
          };
        }
        if (cmd === "mock-report") {
          reports.push(args);
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });

    expect(failCode).toBe(1);
    expect(commands.some((c) => c.includes("run ingest"))).toBe(false);
    expect(reports).toHaveLength(1);
    const summaryText = reports[0][reports[0].indexOf("--summary") + 1];
    expect(summaryText).toBe("Nightly failed at poppler. See run log.");
    const logText = readFileSync(reports[0][reports[0].indexOf("--details") + 1], "utf8");
    expect(logText).toContain("26.01.4");
    expect(logText).toContain("26.10");

    // Patch difference 26.10.9 succeeds on later hour
    const okCode = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 11, 6, 0, 0),
      runCommand: async (cmd, args) => {
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "pdftotext version 26.10.9\n",
            stderr: "",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return {
            exitCode: 0,
            signal: null,
            stdout: JSON.stringify({
              ingested: 0,
              skipped: 1,
              unsupported: 0,
              deferred: 0,
              failed: 0,
              candidatesInserted: 0,
              rowsWritten: 0,
            }),
            stderr: "",
            timedOut: false,
          };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });
    expect(okCode).toBe(0);
  });

  test("missing Keychain items fail with exact security repair commands and secrets are redacted", async () => {
    await writeProdConfig(homeDir);

    for (const missingItem of [KEYCHAIN_INGEST_TOKEN, KEYCHAIN_HC_URL]) {
      const reports: string[][] = [];
      const statePath = join(homeDir, ".config", "diveten-nightly", "state.json");
      await rm(statePath, { force: true });

      const code = await runNightly([], {
        homeDir,
        repoDir: REPO_ROOT,
        now: () => new Date(2026, 10, 11, 5, 0, 0),
        readKeychainSecret: async (itemName) => {
          if (itemName === missingItem) {
            throw new Error(
              `Missing Keychain item "${itemName}". Repair with: security add-generic-password -a "$USER" -s ${itemName} -w`,
            );
          }
          return "top-secret-keychain-value";
        },
        runCommand: async (cmd, args) => {
          if (cmd === process.execPath && args[0] === REPORTER_SCRIPT_PATH) {
            reports.push(args);
          }
          return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
        },
        stdout: () => {},
      });

      expect(code).toBe(1);
      expect(reports).toHaveLength(1);
      const outcome = reports[0][reports[0].indexOf("--outcome") + 1];
      const summary = reports[0][reports[0].indexOf("--summary") + 1];
      expect(outcome).toBe("failed");
      expect(summary).toBe("Nightly failed at secrets. See run log.");
      const logText = readFileSync(reports[0][reports[0].indexOf("--details") + 1], "utf8");
      expect(logText).toContain(`security add-generic-password -a "$USER" -s ${missingItem} -w`);
      expect(logText).not.toContain("top-secret-keychain-value");
    }
  });

  test("outcomes, six summary counts, booklet problem counts, and reporter failure rules", async () => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        return new Response("ok", { status: 200 });
      },
    });
    await writeLocalConfig(homeDir, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/outcomes`,
      reportCommand: ["mock-report"],
    });

    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);

    // 1. ingested > 0 -> update with SHAs and problem counts
    const reports1: string[][] = [];
    const code1 = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 11, 5, 0, 0),
      runCommand: async (cmd, args) => {
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return {
            exitCode: 0,
            signal: null,
            stdout: [
              JSON.stringify({ kind: "booklet", sha256: shaA, problems: 0 }),
              JSON.stringify({ kind: "booklet", sha256: shaB, problems: 4 }),
              JSON.stringify({
                ingested: 2,
                skipped: 1,
                unsupported: 0,
                deferred: 3,
                failed: 0,
                candidatesInserted: 5,
                rowsWritten: 0,
              }),
            ].join("\n"),
            stderr: "",
            timedOut: false,
          };
        }
        if (cmd === "mock-report") reports1.push(args);
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });
    expect(code1).toBe(0);
    expect(reports1[0][reports1[0].indexOf("--outcome") + 1]).toBe("update");
    const summary1 = reports1[0][reports1[0].indexOf("--summary") + 1];
    expect(summary1).toContain(
      "2 stored; 1 skipped; 0 unsupported; 3 deferred; 0 failed; 5 candidate pairs added",
    );
    expect(summary1).toContain(`${shaA} (0 problems)`);
    expect(summary1).toContain(`${shaB} (4 problems)`);

    // 2. Manual trigger with failed > 0 (ingest exited 1) -> failed with partial counts + SHAs
    const reports2: string[][] = [];
    const code2 = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 11, 6, 0, 0),
      env: { ...process.env, CHAT_SCHEDULE_TRIGGER: "manual" },
      runCommand: async (cmd, args) => {
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return {
            exitCode: 1,
            signal: null,
            stdout: [
              JSON.stringify({ kind: "booklet", sha256: shaA, problems: 9 }),
              JSON.stringify({
                ingested: 1,
                skipped: 0,
                unsupported: 0,
                deferred: 0,
                failed: 1,
                candidatesInserted: 0,
                rowsWritten: 0,
              }),
            ].join("\n"),
            stderr: "",
            timedOut: false,
          };
        }
        if (cmd === "mock-report") reports2.push(args);
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });
    expect(code2).toBe(1);
    expect(reports2[0][reports2[0].indexOf("--outcome") + 1]).toBe("failed");
    const summary2 = reports2[0][reports2[0].indexOf("--summary") + 1];
    expect(summary2).toContain(
      "1 stored; 0 skipped; 0 unsupported; 0 deferred; 1 failed; 0 candidate pairs added",
    );
    expect(summary2).toContain(`${shaA} (9 problems)`);

    // 3. Reporter failure marks state failed and exits 1
    await rm(join(homeDir, ".config", "diveten-nightly", "state.json"), { force: true });
    const code3 = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 12, 5, 0, 0),
      runCommand: async (cmd, args) => {
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return {
            exitCode: 0,
            signal: null,
            stdout: JSON.stringify({
              ingested: 0,
              skipped: 1,
              unsupported: 0,
              deferred: 0,
              failed: 0,
              candidatesInserted: 0,
              rowsWritten: 0,
            }),
            stderr: "",
            timedOut: false,
          };
        }
        if (cmd === "mock-report") {
          return {
            exitCode: 1,
            signal: null,
            stdout: "",
            stderr: "report failed",
            timedOut: false,
          };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });
    expect(code3).toBe(1);
    const savedState = await loadNightlyState(
      join(homeDir, ".config", "diveten-nightly", "state.json"),
    );
    expect(savedState?.succeeded).toBe(false);
    expect(savedState?.lastOutcome).toBe("failed");
  });

  describe("daily row budget", () => {
    const pings: string[] = [];
    let origTz: string | undefined;
    let apiUrl: string;

    // Asia/Tokyo is UTC+9: local 05:00 on 2026-11-12 is 20:00 UTC on 2026-11-11, so a new local
    // day can still be the same UTC day.
    beforeEach(async () => {
      origTz = process.env.TZ;
      process.env.TZ = "Asia/Tokyo";
      pings.length = 0;
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname.startsWith("/hc")) pings.push(url.pathname);
          if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
          return new Response("ok");
        },
      });
      apiUrl = `http://127.0.0.1:${server.port}`;
      await writeLocalConfig(homeDir, {
        apiUrl,
        sourcePages: [`${apiUrl}/season`],
        healthchecksUrl: `${apiUrl}/hc/budget`,
        reportCommand: ["mock-report"],
      });
    });

    afterEach(() => {
      if (origTz !== undefined) process.env.TZ = origTz;
      else delete process.env.TZ;
    });

    const maxRowsOf = (args: string[]) => args[args.indexOf("--max-rows") + 1];
    const nothingNew: FakeIngestPass = { exitCode: 0, stdout: ingestSummaryLine({ skipped: 26 }) };
    const nothingNewCounts =
      "0 stored; 26 skipped; 0 unsupported; 0 deferred; 0 failed; 0 candidate pairs added";

    test("both passes share the UTC day's rows across clock and manual runs; 00:00 UTC resets them", async () => {
      expect(DAILY_INGEST_ROW_BUDGET).toBe(1_000_000);
      const shaA = "a".repeat(64);

      // 1. Clock run, 2026-11-11 10:00 local = 01:00 UTC: the re-read pass goes first and uses
      // 30,000 rows; the new-booklet pass gets the other 470,000 and uses 20,000.
      const run1 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 11, 10, 0, 0),
        newPass: {
          exitCode: 0,
          stdout: [
            JSON.stringify({ kind: "booklet", sha256: shaA, problems: 0 }),
            ingestSummaryLine({ ingested: 2, skipped: 26, rowsWritten: 20_000 }),
          ].join("\n"),
        },
        rereadPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({ ingested: 3, skipped: 5, deferred: 20, rowsWritten: 30_000 }),
        },
      });
      expect(run1.code).toBe(0);
      expect(run1.ingestCalls).toHaveLength(2);
      expect(run1.ingestCalls[0].args).toEqual([
        "run",
        "ingest",
        "--local",
        "--api-url",
        `${apiUrl}/`,
        "--reread",
        "--max-rows",
        "1000000",
      ]);
      expect(run1.ingestCalls[0].env.INGEST_TOKEN).toBe("local-test-token-secret");
      expect(run1.ingestCalls[1].args).toContain("--source-page");
      expect(run1.ingestCalls[1].args).not.toContain("--reread");
      expect(maxRowsOf(run1.ingestCalls[1].args)).toBe("970000");
      // The new-booklet pass stops starting work 15 minutes before the run's work budget ends, so
      // the publish step still runs.
      const args = run1.ingestCalls[1].args;
      const maxSeconds = Number(args[args.indexOf("--max-seconds") + 1]);
      const stopAtSeconds = (DEFAULT_HARD_LIMIT_MS - PUBLISH_RESERVE_MS) / 1000 - 30;
      expect(maxSeconds).toBeLessThanOrEqual(stopAtSeconds);
      expect(maxSeconds).toBeGreaterThan(stopAtSeconds - 300);
      expect(run1.outcome).toBe("update");
      expect(run1.summary).toBe(
        `2 stored; 26 skipped; 0 unsupported; 0 deferred; 0 failed; 0 candidate pairs added; re-read 3, 20 still outdated; 0 published, 0 held; 50,000 rows written today of 1,000,000. New booklets: ${shaA} (0 problems).`,
      );
      expect(pings).toEqual(["/hc/budget/start", "/hc/budget"]);
      expect(run1.state?.budgetUtcDate).toBe("2026-11-11");
      expect(run1.state?.rowsWrittenToday).toBe(50_000);
      const rereadStarted = run1.logText.indexOf(
        "Re-read pass started: up to 1000000 rows, 0 of 1000000 used on UTC date 2026-11-11",
      );
      const ingestStarted = run1.logText.indexOf(
        "Ingest pass started: up to 970000 rows, 30000 of 1000000 used on UTC date 2026-11-11",
      );
      expect(rereadStarted).toBeGreaterThan(-1);
      expect(ingestStarted).toBeGreaterThan(rereadStarted);
      expect(run1.logText).toContain("reread stdout:");
      expect(run1.logText).toContain("ingest stdout:");

      // 2. Manual run the same UTC day (12:00 local = 03:00 UTC): both passes get what is left
      const run2 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 11, 12, 0, 0),
        manual: true,
        newPass: nothingNew,
        rereadPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({ ingested: 1, skipped: 8, deferred: 19, rowsWritten: 12_000 }),
        },
      });
      expect(run2.code).toBe(0);
      expect(run2.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["950000", "938000"]);
      expect(run2.outcome).toBe("update");
      expect(run2.summary).toBe(
        `${nothingNewCounts}; re-read 1, 19 still outdated; 0 published, 0 held; 62,000 rows written today of 1,000,000.`,
      );
      expect(run2.state?.rowsWrittenToday).toBe(62_000);

      // 3. Clock run on the next local day, still the same UTC day (05:00 local = 20:00 UTC)
      const run3 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 12, 5, 0, 0),
        newPass: nothingNew,
        rereadPass: { exitCode: 0, stdout: ingestSummaryLine({ skipped: 9, deferred: 19 }) },
      });
      expect(run3.code).toBe(0);
      expect(run3.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["938000", "938000"]);
      expect(run3.outcome).toBe("ok");
      expect(run3.state?.date).toBe("2026-11-12");
      expect(run3.state?.budgetUtcDate).toBe("2026-11-11");
      expect(run3.state?.rowsWrittenToday).toBe(62_000);

      // 4. Manual run after 00:00 UTC (09:00 local = 00:00 UTC on 2026-11-12): a fresh budget
      const run4 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 12, 9, 0, 0),
        manual: true,
        newPass: nothingNew,
        rereadPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({
            ingested: 3,
            skipped: 12,
            deferred: 16,
            rowsWritten: 30_000,
          }),
        },
      });
      expect(run4.code).toBe(0);
      expect(run4.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["1000000", "970000"]);
      expect(run4.state?.budgetUtcDate).toBe("2026-11-12");
      expect(run4.state?.rowsWrittenToday).toBe(30_000);
    });

    test("a Worker-refused run reports the daily-limit phrase once and still succeeds", async () => {
      const phrase = "Worker daily write limit reached; 2 booklets deferred";
      const now = new Date(2026, 10, 11, 10, 0, 0);
      const occurrences = (text: string) => text.split(phrase).length - 1;

      // 1. The new-booklet pass is refused by the Worker.
      const refusedNew = await runWithFakeIngest({
        homeDir,
        now,
        newPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({
            deferred: 2,
            workerBudgetRefused: true,
            workerDeferredBooklets: 2,
          }),
        },
      });
      expect(refusedNew.code).toBe(0);
      expect(occurrences(refusedNew.summary)).toBe(1);
      expect(refusedNew.outcome).toBe("update");
      expect(refusedNew.logText).toContain("Healthchecks success pinged");
      expect(pings).toEqual(["/hc/budget/start", "/hc/budget"]);

      // 2. The re-read pass is refused; the new pass has nothing to do.
      const refusedReread = await runWithFakeIngest({
        homeDir,
        now,
        manual: true,
        newPass: nothingNew,
        rereadPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({
            deferred: 2,
            workerBudgetRefused: true,
            workerDeferredBooklets: 2,
          }),
        },
      });
      expect(refusedReread.code).toBe(0);
      expect(occurrences(refusedReread.summary)).toBe(1);
      expect(refusedReread.outcome).toBe("update");
      expect(refusedReread.logText).toContain("Healthchecks success pinged");

      // 3. Deferrals of the run's own allowance carry no Worker phrase.
      const localOnly = await runWithFakeIngest({
        homeDir,
        now,
        manual: true,
        newPass: { exitCode: 0, stdout: ingestSummaryLine({ deferred: 2 }) },
      });
      expect(localOnly.code).toBe(0);
      expect(localOnly.summary).not.toContain("Worker daily write limit");

      console.log(
        `CHECK A11 phrase=${refusedNew.summary.includes(phrase) ? phrase : "missing"} ` +
          `outcome=${refusedNew.outcome} ` +
          `healthchecks=${refusedNew.logText.includes("Healthchecks success pinged") ? "success" : "missing"} ` +
          `local-only-phrase=${localOnly.summary.includes("Worker daily write limit") ? "present" : "absent"}`,
      );
    });

    test("a pass that dies without a summary spends the rest of the UTC day before failing", async () => {
      const shaD = "d".repeat(64);
      const run1 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 11, 10, 0, 0),
        newPass: {
          exitCode: 1,
          stdout: JSON.stringify({ kind: "booklet", sha256: shaD, problems: 1 }),
          stderr: "ingest crashed",
        },
      });
      expect(run1.code).toBe(1);
      expect(run1.outcome).toBe("failed");
      expect(run1.ingestCalls).toHaveLength(2);
      expect(run1.summary).toBe(
        `Nightly failed at ingest. See run log. re-read 0, 0 still outdated; 0 published, 0 held; 1,000,000 rows written today of 1,000,000. New booklets: ${shaD} (1 problem).`,
      );
      expect(run1.state?.succeeded).toBe(false);
      expect(run1.state?.budgetUtcDate).toBe("2026-11-11");
      expect(run1.state?.rowsWrittenToday).toBe(1_000_000);

      // Clock retry the next hour, same UTC day: both passes run with no rows left
      const run2 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 11, 11, 0, 0),
        newPass: nothingNew,
      });
      expect(run2.code).toBe(0);
      expect(run2.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["0", "0"]);
      expect(run2.outcome).toBe("ok");
      expect(run2.summary).toBe(
        `${nothingNewCounts}; re-read 0, 0 still outdated; 0 published, 0 held; 1,000,000 rows written today of 1,000,000.`,
      );
    });

    test("failed new booklets fail the run after the re-read pass ran first", async () => {
      const run1 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 11, 10, 0, 0),
        newPass: {
          exitCode: 1,
          stdout: ingestSummaryLine({ ingested: 1, skipped: 26, failed: 1, rowsWritten: 21_000 }),
          stderr: "Booklet failed",
        },
        rereadPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({ ingested: 4, skipped: 2, deferred: 20, rowsWritten: 40_000 }),
        },
      });
      expect(run1.code).toBe(1);
      expect(run1.outcome).toBe("failed");
      expect(run1.ingestCalls).toHaveLength(2);
      // The new-booklet pass gets the rows the re-read left.
      expect(run1.ingestCalls[1].args).not.toContain("--reread");
      expect(maxRowsOf(run1.ingestCalls[1].args)).toBe("960000");
      expect(run1.summary).toBe(
        "Nightly failed: 1 stored; 26 skipped; 0 unsupported; 0 deferred; 1 failed; 0 candidate pairs added; re-read 4, 20 still outdated; 0 published, 0 held; 61,000 rows written today of 1,000,000.",
      );
      expect(pings).toEqual(["/hc/budget/start", "/hc/budget/fail"]);
      expect(run1.state?.succeeded).toBe(false);
      expect(run1.state?.rowsWrittenToday).toBe(61_000);
      expect(run1.logText).toContain(
        "Ingest pass started: up to 960000 rows, 40000 of 1000000 used on UTC date 2026-11-11",
      );
    });

    test("one booklet that is not a PDF among many pings success; over 10% fails the run and pings /fail", async () => {
      const now = new Date(2026, 10, 11, 10, 0, 0);
      const run1 = await runWithFakeIngest({
        homeDir,
        now,
        newPass: { exitCode: 0, stdout: ingestSummaryLine({ skipped: 26, notPdf: 1 }) },
      });
      expect(run1.code).toBe(0);
      expect(run1.outcome).toBe("ok");
      expect(run1.summary).toContain(
        "26 skipped; 0 unsupported; 1 not a PDF; 0 deferred; 0 failed",
      );
      expect(run1.summary).not.toContain("Nightly failed");
      expect(run1.logText).toContain("Healthchecks success pinged");
      expect(pings).toEqual(["/hc/budget/start", "/hc/budget"]);

      const run2 = await runWithFakeIngest({
        homeDir,
        now,
        manual: true,
        newPass: {
          exitCode: 1,
          stdout: ingestSummaryLine({ skipped: 8, notPdf: 1 }),
          stderr: "Booklets not a PDF: 1 of 9, over 10%",
        },
      });
      expect(run2.code).toBe(1);
      expect(run2.outcome).toBe("failed");
      expect(
        run2.summary.startsWith(
          "Nightly failed: 0 stored; 8 skipped; 0 unsupported; 1 not a PDF; 0 deferred; 0 failed;",
        ),
      ).toBe(true);
      expect(run2.summary).not.toContain("See run log");
      expect(run2.logText).toContain("Healthchecks /fail pinged");
      expect(pings).toEqual([
        "/hc/budget/start",
        "/hc/budget",
        "/hc/budget/start",
        "/hc/budget/fail",
      ]);
      console.log(
        `CHECK NOTPDF-RUN oneOf27=${run1.outcome} ping1=${pings[1]} oneOf9=${run2.outcome} ping2=${pings[3]} summary2=${run2.summary}`,
      );
    });

    test("failed re-reads still let the new-booklet pass run; the run fails after saving its rows", async () => {
      // 1. Booklet failures in the re-read pass; failed re-reads count as still outdated
      const run1 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 11, 10, 0, 0),
        newPass: nothingNew,
        rereadPass: {
          exitCode: 1,
          stdout: ingestSummaryLine({ ingested: 2, deferred: 4, failed: 1, rowsWritten: 30_000 }),
          stderr: "Stored booklet failed",
        },
      });
      expect(run1.code).toBe(1);
      expect(run1.outcome).toBe("failed");
      expect(run1.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["1000000", "970000"]);
      expect(run1.summary).toBe(
        `Nightly failed: ${nothingNewCounts}; re-read 2, 5 still outdated, 1 failed; 0 published, 0 held; 30,000 rows written today of 1,000,000.`,
      );
      expect(pings).toEqual(["/hc/budget/start", "/hc/budget/fail"]);
      expect(run1.state?.succeeded).toBe(false);
      expect(run1.state?.rowsWrittenToday).toBe(30_000);

      // 2. Clock retry the next hour gets the rest of the day
      pings.length = 0;
      const run2 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 11, 11, 0, 0),
        newPass: nothingNew,
      });
      expect(run2.code).toBe(0);
      expect(run2.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["970000", "970000"]);
      expect(pings).toEqual(["/hc/budget/start", "/hc/budget"]);

      // 3. A re-read pass that exits without a summary fails at the reread stage, spends the day
      // and skips the new-booklet pass
      pings.length = 0;
      const run3 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 13, 10, 0, 0),
        newPass: nothingNew,
        rereadPass: { exitCode: 1, stdout: "", stderr: "R2 fetch failed" },
      });
      expect(run3.code).toBe(1);
      expect(run3.outcome).toBe("failed");
      expect(run3.ingestCalls).toHaveLength(1);
      expect(run3.summary).toBe(
        "Nightly failed at reread. See run log. 1,000,000 rows written today of 1,000,000.",
      );
      expect(pings).toEqual(["/hc/budget/start", "/hc/budget/fail"]);
      expect(run3.state?.budgetUtcDate).toBe("2026-11-13");
      expect(run3.state?.rowsWrittenToday).toBe(1_000_000);
      expect(run3.logText).toContain("reread stderr:\nR2 fetch failed");
    });

    test("a legacy rereadUtcDate for today spends the day; an older one is ignored", async () => {
      const statePath = join(homeDir, ".config", "diveten-nightly", "state.json");
      const legacy = (rereadUtcDate: string) =>
        writeJsonAtomic(statePath, {
          date: "2026-11-10",
          attempts: 1,
          lastAttemptHour: 5,
          succeeded: true,
          rereadUtcDate,
        });
      const now = new Date(2026, 10, 11, 10, 0, 0); // 01:00 UTC on 2026-11-11

      await legacy("2026-11-11");
      expect(await loadNightlyState(statePath, now)).toMatchObject({
        budgetUtcDate: "2026-11-11",
        rowsWrittenToday: DAILY_INGEST_ROW_BUDGET,
      });
      const run1 = await runWithFakeIngest({ homeDir, now, newPass: nothingNew });
      expect(run1.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["0", "0"]);
      expect(run1.state?.rowsWrittenToday).toBe(1_000_000);

      await legacy("2026-11-10");
      const older = await loadNightlyState(statePath, now);
      expect(older?.budgetUtcDate).toBeUndefined();
      expect(older?.rowsWrittenToday).toBeUndefined();
      const run2 = await runWithFakeIngest({ homeDir, now, newPass: nothingNew });
      expect(run2.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["1000000", "1000000"]);
    });

    test("a UTC day the old 90,000 budget already used gets the rest of the new budget", async () => {
      const statePath = join(homeDir, ".config", "diveten-nightly", "state.json");
      // A run under the old budget spent 90,000 rows earlier this UTC day.
      await writeJsonAtomic(statePath, {
        date: "2026-11-10",
        attempts: 1,
        lastAttemptHour: 5,
        succeeded: true,
        budgetUtcDate: "2026-11-11",
        rowsWrittenToday: 90_000,
      });
      const run1 = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 10, 11, 10, 0, 0), // 01:00 UTC on 2026-11-11
        newPass: nothingNew,
        rereadPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({ ingested: 3, rowsWritten: 30_000 }),
        },
      });
      expect(run1.code).toBe(0);
      expect(run1.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["910000", "880000"]);
      expect(run1.logText).toContain(
        "Re-read pass started: up to 910000 rows, 90000 of 1000000 used on UTC date 2026-11-11",
      );
      expect(run1.logText).toContain(
        "Ingest pass started: up to 880000 rows, 120000 of 1000000 used on UTC date 2026-11-11",
      );
      expect(run1.summary).toContain("120,000 rows written today of 1,000,000");
      expect(run1.state?.rowsWrittenToday).toBe(120_000);
    });

    test("rows a pass writes after 00:00 UTC count for the new UTC day", async () => {
      const statePath = join(homeDir, ".config", "diveten-nightly", "state.json");
      const readState = () => JSON.parse(readFileSync(statePath, "utf8")) as NightlyState;
      // 50,000 rows already used on 2026-11-11 by an earlier run that UTC day.
      await writeJsonAtomic(statePath, {
        date: "2026-11-12",
        attempts: 1,
        lastAttemptHour: 5,
        succeeded: true,
        budgetUtcDate: "2026-11-11",
        rowsWrittenToday: 50_000,
      });

      // 1. Manual run at 23:50 UTC; the clock passes 00:00 UTC during the re-read pass.
      let clock = new Date(Date.UTC(2026, 10, 11, 23, 50, 0));
      const inFlight: Pick<NightlyState, "budgetUtcDate" | "rowsWrittenToday">[] = [];
      const run1 = await runWithFakeIngest({
        homeDir,
        now: () => clock,
        manual: true,
        onIngest: (args) => {
          const { budgetUtcDate, rowsWrittenToday } = readState();
          inFlight.push({ budgetUtcDate, rowsWrittenToday });
          if (args.includes("--reread")) clock = new Date(Date.UTC(2026, 10, 12, 0, 10, 0));
        },
        newPass: { exitCode: 0, stdout: ingestSummaryLine({ ingested: 1, rowsWritten: 20_000 }) },
        rereadPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({ ingested: 3, rowsWritten: 30_000 }),
        },
      });
      expect(run1.code).toBe(0);
      // The re-read gets the old day's 950,000; the new-booklet pass the new day's rest.
      expect(run1.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["950000", "970000"]);
      // The re-read's run deadline falls after 00:00 UTC, so its crash marker spends the new day.
      expect(inFlight).toEqual([
        { budgetUtcDate: "2026-11-12", rowsWrittenToday: 1_000_000 },
        { budgetUtcDate: "2026-11-12", rowsWrittenToday: 1_000_000 },
      ]);
      expect(run1.logText).toContain(
        "Re-read pass ended after 00:00 UTC: its rows count for UTC date 2026-11-12",
      );
      expect(run1.logText).toContain(
        "Ingest pass started: up to 970000 rows, 30000 of 1000000 used on UTC date 2026-11-12",
      );
      expect(run1.summary).toContain("50,000 rows written today of 1,000,000");
      expect(run1.state?.budgetUtcDate).toBe("2026-11-12");
      expect(run1.state?.rowsWrittenToday).toBe(50_000);

      // 2. A crash marker for 2026-11-12 left by a pass that started at 23:50 UTC: a run at 23:55
      // UTC gets no rows and keeps the marker, so a run after 00:00 UTC gets none either.
      await writeJsonAtomic(statePath, {
        ...readState(),
        budgetUtcDate: "2026-11-12",
        rowsWrittenToday: DAILY_INGEST_ROW_BUDGET,
      });
      const run2 = await runWithFakeIngest({
        homeDir,
        now: new Date(Date.UTC(2026, 10, 11, 23, 55, 0)),
        manual: true,
        newPass: nothingNew,
      });
      expect(run2.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["0", "0"]);
      expect(run2.state?.budgetUtcDate).toBe("2026-11-12");
      expect(run2.state?.rowsWrittenToday).toBe(1_000_000);
      const run3 = await runWithFakeIngest({
        homeDir,
        now: new Date(Date.UTC(2026, 10, 12, 0, 30, 0)),
        manual: true,
        newPass: nothingNew,
      });
      expect(run3.ingestCalls.map((c) => maxRowsOf(c.args))).toEqual(["0", "0"]);
    });
  });

  describe("manual runs and the day's scheduled run", () => {
    const pings: string[] = [];
    let origTz: string | undefined;
    let statePath: string;
    const nothingNew: FakeIngestPass = {
      exitCode: 0,
      stdout: ingestSummaryLine({ skipped: 26 }),
    };
    const maxRowsOf = (args: string[]) => args[args.indexOf("--max-rows") + 1];

    // America/Montreal is UTC-5 in December: local 00:35 and 05:00 on 2026-12-08 are 05:35 and
    // 10:00 UTC, the same UTC day.
    beforeEach(async () => {
      origTz = process.env.TZ;
      process.env.TZ = "America/Montreal";
      pings.length = 0;
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname.startsWith("/hc")) pings.push(url.pathname);
          if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
          return new Response("ok");
        },
      });
      const apiUrl = `http://127.0.0.1:${server.port}`;
      await writeLocalConfig(homeDir, {
        apiUrl,
        sourcePages: [`${apiUrl}/season`],
        healthchecksUrl: `${apiUrl}/hc/day`,
        reportCommand: ["mock-report"],
      });
      statePath = join(homeDir, ".config", "diveten-nightly", "state.json");
    });

    afterEach(() => {
      if (origTz !== undefined) process.env.TZ = origTz;
      else delete process.env.TZ;
    });

    const morningDone = {
      date: "2026-12-08",
      attempts: 1,
      lastAttemptHour: 5,
      succeeded: true,
      budgetUtcDate: "2026-12-08",
      rowsWrittenToday: 425_000,
    };

    test("the daytime run loads on what the morning left of the day, pings nothing and keeps the morning's state", async () => {
      // The state a runner without the daytime run saves: no backlog.
      await writeJsonAtomic(statePath, morningDone, 0o600);
      const atTwo = new Date(2026, 11, 8, 14, 20, 0);

      const day = await runWithFakeIngest({
        homeDir,
        now: atTwo,
        newPass: {
          exitCode: 1,
          stdout: ingestSummaryLine({ ingested: 2, deferred: 7, failed: 1, rowsWritten: 50_000 }),
        },
      });
      expect(day.outcome).toBe("failed");
      expect(maxRowsOf(day.ingestCalls[0].args)).toBe("575000");
      expect(pings).toEqual([]);
      expect(day.state).toMatchObject({
        date: "2026-12-08",
        attempts: 1,
        lastAttemptHour: 5,
        succeeded: true,
        rowsWrittenToday: 475_000,
        dayRunDate: "2026-12-08",
        backlog: 7,
      });
      // One daytime run a day, and its failure leaves the next morning's run due.
      expect(evaluateEligibility(day.state, new Date(2026, 11, 8, 15, 20, 0), "clock")).toEqual({
        eligible: false,
        reason: "already succeeded today",
      });
      expect(evaluateEligibility(day.state, new Date(2026, 11, 9, 5, 0, 0), "clock")).toMatchObject(
        { eligible: true, daytime: false },
      );
    });

    test("the daytime run starts only from 14:00 to 16:00, after the morning, while something is left", () => {
      const at = (hour: number, state: NightlyState) =>
        evaluateEligibility(state, new Date(2026, 11, 8, hour, 0, 0), "clock");
      const left: NightlyState = { ...morningDone, backlog: 3 };
      expect(at(13, left)).toMatchObject({ eligible: false });
      expect(at(14, left)).toMatchObject({ eligible: true, daytime: true });
      expect(at(15, left)).toMatchObject({ eligible: true, daytime: true });
      expect(at(16, left)).toMatchObject({ eligible: false });
      expect(at(14, { ...left, backlog: 0 })).toEqual({
        eligible: false,
        reason: "nothing left to load",
      });
      // A morning still to retry comes first; one out of attempts does not hold the daytime run.
      expect(at(14, { ...left, succeeded: false })).toMatchObject({
        eligible: true,
        daytime: false,
      });
      expect(at(14, { ...left, succeeded: false, attempts: 3 })).toMatchObject({
        eligible: true,
        daytime: true,
      });
    });

    test("a crashed daytime run's lock is removed the next morning; a morning run's lock stays", async () => {
      const lockPath = join(homeDir, ".config", "diveten-nightly", "run.lock");
      const lock = {
        runId: "crashed",
        pid: 999_999,
        owner: "child",
        startedAt: new Date(2026, 11, 8, 14, 20, 0).toISOString(),
        trigger: "clock",
      };
      const atFive = new Date(2026, 11, 9, 5, 0, 0);
      await writeJsonAtomic(lockPath, lock, 0o600);
      const lines: string[] = [];
      await runNightly(["--local"], {
        homeDir,
        repoDir: REPO_ROOT,
        now: () => atFive,
        env: { ...process.env, CHAT_SCHEDULE_TRIGGER: undefined },
        stdout: (line) => lines.push(line),
      });
      expect(lines).toEqual(["skipped run in progress"]);

      await writeJsonAtomic(lockPath, { ...lock, daytime: true }, 0o600);
      const morning = await runWithFakeIngest({ homeDir, now: atFive, newPass: nothingNew });
      expect(morning.code).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
    });

    test("a manual run before 05:00 leaves the day's attempts, hour and 05:00 run in place", async () => {
      // Yesterday's scheduled run succeeded.
      await writeJsonAtomic(
        statePath,
        {
          date: "2026-12-07",
          attempts: 1,
          lastAttemptHour: 5,
          succeeded: true,
          lastOutcome: "ok",
          budgetUtcDate: "2026-12-07",
          rowsWrittenToday: 40_000,
        },
        0o600,
      );

      // 1. A manual run at 00:35 local succeeds. It uses no attempt, records no hour and does
      // not mark the day succeeded; its rows count for the UTC day.
      const early = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 11, 8, 0, 35, 0),
        manual: true,
        newPass: nothingNew,
        rereadPass: {
          exitCode: 0,
          stdout: ingestSummaryLine({ ingested: 1, skipped: 25, rowsWritten: 12_000 }),
        },
      });
      expect(early.code).toBe(0);
      expect(early.outcome).toBe("update");
      expect(early.state).toMatchObject({
        date: "2026-12-08",
        attempts: 0,
        lastAttemptHour: null,
        succeeded: false,
        lastOutcome: "update",
        budgetUtcDate: "2026-12-08",
        rowsWrittenToday: 12_000,
      });

      // 2. The 05:00 clock tick is still eligible.
      const atFive = new Date(2026, 11, 8, 5, 0, 0);
      expect(evaluateEligibility(early.state, atFive, "clock").eligible).toBe(true);

      // 3. The 05:00 clock run runs, pings Healthchecks and reports; the early rows stay spent.
      const clock = await runWithFakeIngest({ homeDir, now: atFive, newPass: nothingNew });
      expect(clock.code).toBe(0);
      expect(clock.outcome).toBe("ok");
      expect(clock.ingestCalls[0].args).toContain("--reread");
      expect(maxRowsOf(clock.ingestCalls[0].args)).toBe("988000");
      expect(pings).toEqual(["/hc/day/start", "/hc/day", "/hc/day/start", "/hc/day"]);
      expect(clock.state).toMatchObject({
        date: "2026-12-08",
        attempts: 1,
        lastAttemptHour: 5,
        succeeded: true,
      });
      expect(evaluateEligibility(clock.state, new Date(2026, 11, 8, 6, 0, 0), "clock")).toEqual({
        eligible: false,
        reason: "already succeeded today",
      });
    });

    test("a manual run at 10:00 marks the day succeeded, so the 11:00 clock tick skips", async () => {
      const late = await runWithFakeIngest({
        homeDir,
        now: new Date(2026, 11, 8, 10, 0, 0),
        manual: true,
        newPass: nothingNew,
      });
      expect(late.code).toBe(0);
      expect(late.state).toMatchObject({
        date: "2026-12-08",
        attempts: 1,
        lastAttemptHour: 10,
        succeeded: true,
      });
      expect(evaluateEligibility(late.state, new Date(2026, 11, 8, 11, 0, 0), "clock")).toEqual({
        eligible: false,
        reason: "already succeeded today",
      });
    });
  });

  test("final-state persistence failure returns failure and corrects an earlier successful report", async () => {
    // 1. Successful correction reporter case
    const f3Home = join(tempRoot, "f3-home");
    const pings: string[] = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        if (url.pathname === "/api/health") return Response.json({ ok: true });
        if (url.pathname.startsWith("/hc")) {
          pings.push(url.pathname);
          return new Response("ok", { status: 200 });
        }
        return new Response("ok");
      },
    });

    await writeLocalConfig(f3Home, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/state-test`,
      reportCommand: ["mock-report"],
    });

    const f3StatePath = join(f3Home, ".config", "diveten-nightly", "state.json");
    const f3LockPath = join(f3Home, ".config", "diveten-nightly", "run.lock");
    const stdoutLines1: string[] = [];
    const reports1: { outcome: string; summary: string }[] = [];

    const code1 = await runNightly(["--local"], {
      homeDir: f3Home,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 12, 6, 0, 0),
      stdout: (line: string) => stdoutLines1.push(line),
      runCommand: async (cmd, args) => {
        if (cmd === "git" || (args[0] === "install" && args[1] === "--frozen-lockfile")) {
          return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "pdftotext version 26.10.0\n",
            stderr: "",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return {
            exitCode: 0,
            signal: null,
            stdout: `${JSON.stringify({
              ingested: 0,
              skipped: 1,
              unsupported: 0,
              deferred: 0,
              failed: 0,
              candidatesInserted: 0,
              rowsWritten: 0,
            })}\n`,
            stderr: "",
            timedOut: false,
          };
        }
        if (cmd === "mock-report") {
          const outcomeIdx = args.indexOf("--outcome");
          const summaryIdx = args.indexOf("--summary");
          reports1.push({
            outcome: outcomeIdx >= 0 ? args[outcomeIdx + 1] : "",
            summary: summaryIdx >= 0 ? args[summaryIdx + 1] : "",
          });
          // On the first reporter completion, simulate filesystem fault: replace state.json with a directory
          if (reports1.length === 1) {
            if (existsSync(f3StatePath)) unlinkSync(f3StatePath);
            mkdirSync(f3StatePath);
          }
          return { exitCode: 0, signal: null, stdout: "ok\n", stderr: "", timedOut: false };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
    });

    expect(code1).toBe(1);
    expect(stdoutLines1.some((l) => l.startsWith("failed") && l.includes("state"))).toBe(true);
    expect(reports1).toHaveLength(2);
    expect(reports1[0].outcome).toBe("ok");
    expect(reports1[1].outcome).toBe("failed");
    expect(reports1[1].summary).toContain("state");
    expect(pings[pings.length - 1]).toBe("/hc/state-test/fail");
    expect(existsSync(f3LockPath)).toBe(false);
    expect(statSync(f3StatePath).isDirectory()).toBe(true);

    // 2. Case where correction reporter fails
    const f3Home2 = join(tempRoot, "f3-home-corr-fail");
    const stdoutLines2: string[] = [];
    const reports2: { outcome: string; summary: string }[] = [];

    await writeLocalConfig(f3Home2, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/state-test-fail`,
      reportCommand: ["mock-report"],
    });

    const f3StatePath2 = join(f3Home2, ".config", "diveten-nightly", "state.json");
    const f3LockPath2 = join(f3Home2, ".config", "diveten-nightly", "run.lock");

    const code2 = await runNightly(["--local"], {
      homeDir: f3Home2,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 12, 6, 0, 0),
      stdout: (line: string) => stdoutLines2.push(line),
      runCommand: async (cmd, args) => {
        if (cmd === "git" || (args[0] === "install" && args[1] === "--frozen-lockfile")) {
          return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "pdftotext version 26.10.0\n",
            stderr: "",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return {
            exitCode: 0,
            signal: null,
            stdout: `${JSON.stringify({
              ingested: 0,
              skipped: 1,
              unsupported: 0,
              deferred: 0,
              failed: 0,
              candidatesInserted: 0,
              rowsWritten: 0,
            })}\n`,
            stderr: "",
            timedOut: false,
          };
        }
        if (cmd === "mock-report") {
          const outcomeIdx = args.indexOf("--outcome");
          const summaryIdx = args.indexOf("--summary");
          reports2.push({
            outcome: outcomeIdx >= 0 ? args[outcomeIdx + 1] : "",
            summary: summaryIdx >= 0 ? args[summaryIdx + 1] : "",
          });
          if (reports2.length === 1) {
            if (existsSync(f3StatePath2)) unlinkSync(f3StatePath2);
            mkdirSync(f3StatePath2);
            return { exitCode: 0, signal: null, stdout: "ok\n", stderr: "", timedOut: false };
          }
          // Correction reporter fails
          return {
            exitCode: 1,
            signal: null,
            stdout: "",
            stderr: "correction network failure\n",
            timedOut: false,
          };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
    });

    expect(code2).toBe(1);
    expect(stdoutLines2.some((l) => l.startsWith("failed") && l.includes("state"))).toBe(true);
    expect(existsSync(f3LockPath2)).toBe(false);
    expect(statSync(f3StatePath2).isDirectory()).toBe(true);
  });

  test("clock retry budget across hours, overlapping lock skips, and manual locked skip", async () => {
    const configDir = join(homeDir, ".config", "diveten-nightly");
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        return new Response("ok", { status: 200 });
      },
    });
    await writeLocalConfig(homeDir, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/budget`,
      reportCommand: ["mock-report"],
    });

    const failingDeps = (hour: number): NightlyDeps => ({
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 11, hour, 5, 0),
      runCommand: async (cmd, args) => {
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          return { exitCode: 1, signal: null, stdout: "", stderr: "boom", timedOut: false };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });

    // Attempt 1 at 05:05 -> fails, attempts = 1
    expect(await runNightly(["--local"], failingDeps(5))).toBe(1);
    // Same hour 05:05 -> skipped, attempts stays 1
    const sameHourLines: string[] = [];
    expect(
      await runNightly(["--local"], {
        ...failingDeps(5),
        stdout: (line) => sameHourLines.push(line),
      }),
    ).toBe(0);
    expect(sameHourLines).toEqual(["skipped already attempted this hour"]);
    expect((await loadNightlyState(join(configDir, "state.json")))?.attempts).toBe(1);

    // Attempts 2 and 3 at 06:05 and 07:05
    expect(await runNightly(["--local"], failingDeps(6))).toBe(1);
    expect(await runNightly(["--local"], failingDeps(7))).toBe(1);
    expect((await loadNightlyState(join(configDir, "state.json")))?.attempts).toBe(3);

    // 4th clock attempt at 08:05 -> skipped
    const capLines: string[] = [];
    expect(
      await runNightly(["--local"], {
        ...failingDeps(8),
        stdout: (line) => capLines.push(line),
      }),
    ).toBe(0);
    expect(capLines).toEqual(["skipped daily attempt limit reached"]);
    expect((await loadNightlyState(join(configDir, "state.json")))?.attempts).toBe(3);

    // Held lock blocks even manual trigger without modifying lock or state
    const lockPath = join(configDir, "run.lock");
    await writeJsonAtomic(lockPath, {
      runId: "other-run",
      pid: 999999,
      owner: "child",
      startedAt: "2026-11-11T08:00:00Z",
      trigger: "clock",
    });
    const manualLockedLines: string[] = [];
    expect(
      await runNightly(["--local"], {
        ...failingDeps(8),
        env: { ...process.env, CHAT_SCHEDULE_TRIGGER: "manual" },
        stdout: (line) => manualLockedLines.push(line),
      }),
    ).toBe(0);
    expect(manualLockedLines).toEqual(["skipped run in progress"]);
    expect(existsSync(lockPath)).toBe(true);
    expect((await loadNightlyState(join(configDir, "state.json")))?.attempts).toBe(3);
    await rm(lockPath, { force: true });

    // Overlapping contenders on fresh day: only one acquires lock and runs
    const contenderGate = Promise.withResolvers<void>();
    const contenderEntered = Promise.withResolvers<void>();
    let runs = 0;
    const contenderLines: string[] = [];
    const baseContenderDeps: NightlyDeps = {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 12, 5, 0, 0),
      runCommand: async (cmd, args) => {
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          if (!args.includes("--reread")) runs++;
          contenderEntered.resolve();
          await contenderGate.promise;
          return {
            exitCode: 0,
            signal: null,
            stdout: JSON.stringify({
              ingested: 0,
              skipped: 1,
              unsupported: 0,
              deferred: 0,
              failed: 0,
              candidatesInserted: 0,
              rowsWritten: 0,
            }),
            stderr: "",
            timedOut: false,
          };
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: (line) => contenderLines.push(line),
    };

    const p1 = runNightly(["--local"], baseContenderDeps);
    const p2 = runNightly(["--local"], baseContenderDeps);
    await contenderEntered.promise;
    const manualWhileBusy = await runNightly(["--local"], {
      ...baseContenderDeps,
      env: { ...process.env, CHAT_SCHEDULE_TRIGGER: "manual" },
    });
    expect(manualWhileBusy).toBe(0);
    contenderGate.resolve();
    expect(await p1).toBe(0);
    expect(await p2).toBe(0);
    expect(runs).toBe(1);
    expect(contenderLines).toContain("skipped run in progress");
    expect(contenderLines.filter((line) => line.startsWith("skipped "))).toHaveLength(2);
    expect((await loadNightlyState(join(configDir, "state.json")))?.attempts).toBe(1);
  });

  test("shortened deadline terminates actual child process group and releases lock", async () => {
    const pidFile = join(tempRoot, "child-pids.json");
    const reports: string[][] = [];
    const pings: string[] = [];

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        if (url.pathname === "/api/health") return Response.json({ ok: true });
        if (url.pathname.startsWith("/hc")) {
          pings.push(url.pathname);
          return new Response("ok", { status: 200 });
        }
        return new Response("ok");
      },
    });
    await writeLocalConfig(homeDir, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/deadline`,
      reportCommand: ["mock-report"],
    });

    const code = await runNightly(["--local"], {
      homeDir,
      repoDir: REPO_ROOT,
      now: () => new Date(2026, 10, 11, 5, 0, 0),
      hardLimitMs: 550,
      cleanupReserveMs: 250,
      runCommand: async (cmd, args, opts) => {
        if (cmd === "pdftotext") {
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "pdftotext version 26.10.0",
            timedOut: false,
          };
        }
        if (cmd === "git" || (args[0] === "install" && args[1] === "--frozen-lockfile")) {
          return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
        }
        if (cmd === "mock-report") {
          reports.push(args);
          return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
        }
        if (args[0] === "run" && args[1] === "ingest") {
          // Run an actual subprocess that spawns a grandchild process in the same process group
          return runProcessGroup(
            process.execPath,
            [
              "-e",
              `
              const { spawn } = require("node:child_process");
              const { writeFileSync } = require("node:fs");
              const gc = spawn("sleep", ["60"], { stdio: "ignore" });
              writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ parentPid: process.pid, childPid: gc.pid }));
              const done = Promise.withResolvers();
              gc.once("close", done.resolve);
              await done.promise;
              `,
            ],
            opts,
          );
        }
        return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
      },
      stdout: () => {},
    });

    expect(code).toBe(1);
    expect(existsSync(join(homeDir, ".config", "diveten-nightly", "run.lock"))).toBe(false);
    expect(pings).toEqual(["/hc/deadline/start", "/hc/deadline/fail"]);
    expect(reports).toHaveLength(1);
    expect(reports[0][reports[0].indexOf("--outcome") + 1]).toBe("failed");

    const recorded = JSON.parse(readFileSync(pidFile, "utf8")) as {
      parentPid: number;
      childPid: number;
    };
    const isAlive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(isAlive(recorded.parentPid)).toBe(false);
    expect(isAlive(recorded.childPid)).toBe(false);
    const parentDead = isAlive(recorded.parentPid) ? 0 : 1;
    const childDead = isAlive(recorded.childPid) ? 0 : 1;
    console.log(
      `CHECK A4 backstop parentDead=${parentDead} childDead=${childDead} groupKilledAtDeadline=${parentDead && childDead ? 1 : 0}`,
    );
  });

  test("cancellation stops a SIGTERM-ignoring descendant even when its leader closes first", async () => {
    const f1Dir = join(tempRoot, "f1-repro");
    await mkdir(f1Dir, { recursive: true, mode: 0o700 });
    const descendantPidFile = join(f1Dir, "descendant.pid");
    const leaderPidFile = join(f1Dir, "leader.pid");
    const heartbeatFile = join(f1Dir, "heartbeat.txt");
    const descendantScript = join(f1Dir, "descendant.sh");
    const leaderScript = join(f1Dir, "leader.sh");

    await writeFile(
      descendantScript,
      `#!/bin/sh
trap '' TERM
echo $$ > "${descendantPidFile}"
exec <&- >&- 2>&-
for i in $(seq 1 50); do
  echo "$(date +%s%N)" >> "${heartbeatFile}"
  sleep 0.1
done
`,
      { mode: 0o755 },
    );

    await writeFile(
      leaderScript,
      `#!/bin/sh
echo $$ > "${leaderPidFile}"
"${descendantScript}" &
echo "READY"
wait
`,
      { mode: 0o755 },
    );

    let leaderPid: number | undefined;
    let descendantPid: number | undefined;

    const countHeartbeats = () => {
      if (!existsSync(heartbeatFile)) return 0;
      return readFileSync(heartbeatFile, "utf8").trim().split("\n").filter(Boolean).length;
    };

    const isProcessActive = (pid: number) => {
      try {
        process.kill(pid, 0);
      } catch {
        return false;
      }
      try {
        const psOut = execSync(`ps -o stat= -p ${pid}`).toString("utf8").trim();
        if (!psOut || psOut.includes("Z")) return false;
        return true;
      } catch {
        return false;
      }
    };

    try {
      const ac = new AbortController();
      const cmdPromise = runProcessGroup("/bin/sh", [leaderScript], {
        cwd: f1Dir,
        env: process.env as Record<string, string | undefined>,
        signal: ac.signal,
      });

      // Real child process handshake requires short poll against the OS filesystem
      const start = Date.now();
      while (Date.now() - start < 5000) {
        if (existsSync(descendantPidFile) && existsSync(leaderPidFile) && countHeartbeats() >= 2) {
          break;
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 50);
        await promise;
      }
      expect(existsSync(descendantPidFile)).toBe(true);
      expect(existsSync(leaderPidFile)).toBe(true);
      leaderPid = Number(readFileSync(leaderPidFile, "utf8").trim());
      descendantPid = Number(readFileSync(descendantPidFile, "utf8").trim());

      ac.abort();
      const res = await cmdPromise;

      expect(res.timedOut).toBe(true);
      expect(isProcessActive(descendantPid)).toBe(false);

      const heartbeatsAtSettle = countHeartbeats();
      // Verify real external process heartbeat ceases to advance after group SIGKILL
      const { promise: settlePromise, resolve: resolveSettle } = Promise.withResolvers<void>();
      setTimeout(resolveSettle, 200);
      await settlePromise;
      const heartbeatsAfter = countHeartbeats();
      expect(heartbeatsAfter).toBe(heartbeatsAtSettle);
    } finally {
      if (descendantPid) {
        try {
          process.kill(-descendantPid, "SIGKILL");
        } catch {}
        try {
          process.kill(descendantPid, "SIGKILL");
        } catch {}
      }
      if (leaderPid) {
        try {
          process.kill(-leaderPid, "SIGKILL");
        } catch {}
        try {
          process.kill(leaderPid, "SIGKILL");
        } catch {}
      }
    }
  });

  test("SIGINT and SIGTERM during the cleanup reporter stop its process group and release the owned lock", async () => {
    const isProcessActive = (pid: number) => {
      try {
        process.kill(pid, 0);
      } catch {
        return false;
      }
      try {
        const psOut = execSync(`ps -o stat= -p ${pid}`).toString("utf8").trim();
        if (!psOut || psOut.includes("Z")) return false;
        return true;
      } catch {
        return false;
      }
    };

    async function runCase(signalToSend: "SIGINT" | "SIGTERM", interruptCorrection: boolean) {
      const caseDir = join(
        tempRoot,
        `f2-${signalToSend.toLowerCase()}${interruptCorrection ? "-second" : ""}`,
      );
      const caseHome = join(caseDir, "home");
      const configDir = join(caseHome, ".config", "diveten-nightly");
      await mkdir(configDir, { recursive: true, mode: 0o700 });

      const lockPath = join(configDir, "run.lock");
      const statePath = join(configDir, "state.json");
      const configPath = join(configDir, "config.json");
      const readyFile = join(caseDir, "reporter-ready.txt");
      const reporterPidFile = join(caseDir, "reporter.pid");
      const correctionReadyFile = join(caseDir, "correction-ready.txt");
      const reportLogFile = join(caseDir, "report-log.txt");
      const blockCorrectionFile = join(caseDir, "block-correction.txt");

      if (interruptCorrection) {
        await writeFile(blockCorrectionFile, "1");
      }

      const pings: string[] = [];
      const testServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
          if (url.pathname === "/api/health") return Response.json({ ok: true });
          if (url.pathname.startsWith("/hc")) {
            pings.push(url.pathname);
            return new Response("ok", { status: 200 });
          }
          return new Response("ok");
        },
      });

      const reporterScript = join(caseDir, "reporter.sh");
      await writeFile(
        reporterScript,
        `#!/bin/sh
outcome=""
while [ $# -gt 0 ]; do
  if [ "$1" = "--outcome" ]; then
    outcome="$2"
    shift 2
  else
    shift
  fi
done
echo $$ > "${reporterPidFile}"
if [ "$outcome" = "failed" ]; then
  if [ -f "${blockCorrectionFile}" ]; then
    echo "CORRECTION-READY" > "${correctionReadyFile}"
    for i in $(seq 1 40); do
      sleep 0.1
    done
    exit 0
  else
    echo "REPORT-FAILED-RECORDED" >> "${reportLogFile}"
    exit 0
  fi
fi
echo "READY" > "${readyFile}"
for i in $(seq 1 40); do
  sleep 0.1
done
`,
        { mode: 0o755 },
      );

      await writeFile(
        configPath,
        JSON.stringify(
          {
            sessionId: TEST_SESSION_ID,
            local: {
              apiUrl: `http://127.0.0.1:${testServer.port}`,
              sourcePages: [`http://127.0.0.1:${testServer.port}/season`],
              ingestToken: "local-token-secret",
              healthchecksUrl: `http://127.0.0.1:${testServer.port}/hc`,
              reportCommand: [reporterScript],
            },
          },
          null,
          2,
        ),
      );

      const runnerChildScript = join(caseDir, "runner-child.ts");
      await writeFile(
        runnerChildScript,
        `import { runNightly, runProcessGroup } from "${resolve(REPO_ROOT, "scripts/nightly.ts")}";

const injectedRunCommand = async (
  cmd: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; signal?: AbortSignal },
) => {
  if (cmd === "git" || (args[0] === "install" && args[1] === "--frozen-lockfile")) {
    return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
  }
  if (cmd === "pdftotext") {
    return { exitCode: 0, signal: null, stdout: "pdftotext version 26.10.0\\n", stderr: "", timedOut: false };
  }
  if (args[0] === "run" && args[1] === "ingest") {
    return {
      exitCode: 0,
      signal: null,
      stdout: JSON.stringify({
        ingested: 0,
        skipped: 1,
        unsupported: 0,
        deferred: 0,
        failed: 0,
        candidatesInserted: 0,
        rowsWritten: 0,
      }) + "\\n",
      stderr: "",
      timedOut: false,
    };
  }
  if (cmd === ${JSON.stringify(reporterScript)}) {
    return runProcessGroup(cmd, args, opts);
  }
  throw new Error("Unexpected command: " + cmd + " " + args.join(" "));
};

const code = await runNightly(["--local"], {
  homeDir: ${JSON.stringify(caseHome)},
  repoDir: ${JSON.stringify(REPO_ROOT)},
  now: () => new Date(2026, 10, 12, 6, 0, 0),
  runCommand: injectedRunCommand,
  hardLimitMs: 10000,
  cleanupReserveMs: 5000,
  healthTimeoutMs: 2000,
  healthPollIntervalMs: 100,
});
process.exit(code);
`,
      );

      let runnerChild: ChildProcess | undefined;
      let reporterPid: number | undefined;

      try {
        runnerChild = spawn(process.execPath, [runnerChildScript], {
          stdio: ["ignore", "pipe", "pipe"],
        });

        // Wait for reporter ready handshake
        const start = Date.now();
        while (Date.now() - start < 5000) {
          if (existsSync(readyFile) && existsSync(reporterPidFile)) {
            break;
          }
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, 50);
          await promise;
        }

        expect(existsSync(readyFile)).toBe(true);
        expect(existsSync(reporterPidFile)).toBe(true);
        reporterPid = Number(readFileSync(reporterPidFile, "utf8").trim());

        const runnerPid = runnerChild.pid;
        expect(typeof runnerPid).toBe("number");
        if (runnerPid === undefined) throw new Error("Missing runner child pid");
        // Signal runner child during cleanup reporter
        process.kill(runnerPid, signalToSend);
        if (interruptCorrection) {
          // Wait for correction reporter ready handshake
          const corrStart = Date.now();
          while (Date.now() - corrStart < 5000) {
            if (existsSync(correctionReadyFile)) {
              break;
            }
            const { promise, resolve } = Promise.withResolvers<void>();
            setTimeout(resolve, 50);
            await promise;
          }
          expect(existsSync(correctionReadyFile)).toBe(true);

          // Send second signal to interrupt the correction pass
          process.kill(runnerPid, signalToSend);
        }

        const { promise: exitPromise, resolve: resolveExit } = Promise.withResolvers<
          number | null
        >();
        runnerChild.on("close", (code) => resolveExit(code));
        const exitCode = await exitPromise;

        expect(exitCode).toBe(1);
        expect(existsSync(lockPath)).toBe(false);
        expect(isProcessActive(reporterPid)).toBe(false);

        const state = await loadNightlyState(statePath);
        expect(state?.attempts).toBe(1);
        expect(state?.lastOutcome).toBe("failed");

        if (!interruptCorrection) {
          expect(existsSync(reportLogFile)).toBe(true);
          expect(readFileSync(reportLogFile, "utf8")).toContain("REPORT-FAILED-RECORDED");
          expect(pings).toContain("/hc/fail");
        }
      } finally {
        if (reporterPid) {
          try {
            process.kill(-reporterPid, "SIGKILL");
          } catch {}
          try {
            process.kill(reporterPid, "SIGKILL");
          } catch {}
        }
        if (runnerChild?.pid) {
          try {
            process.kill(runnerChild.pid, "SIGKILL");
          } catch {}
        }
        testServer.stop(true);
      }
    }

    await runCase("SIGINT", false);
    await runCase("SIGTERM", false);
    await runCase("SIGTERM", true);
  });

  test("termination during final state persistence corrects a delivered success and permits a later clock retry", async () => {
    const caseDir = join(tempRoot, "f4-state-signal");
    const caseHome = join(caseDir, "home");
    const configDir = join(caseHome, ".config", "diveten-nightly");
    await mkdir(configDir, { recursive: true, mode: 0o700 });

    const lockPath = join(configDir, "run.lock");
    const statePath = join(configDir, "state.json");
    const configPath = join(configDir, "config.json");
    const reportsLogFile = join(caseDir, "reports.jsonl");

    const pings: string[] = [];
    const testServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        if (url.pathname === "/api/health") return Response.json({ ok: true });
        if (url.pathname.startsWith("/hc")) {
          pings.push(url.pathname);
          return new Response("ok", { status: 200 });
        }
        return new Response("ok");
      },
    });

    await writeFile(
      configPath,
      JSON.stringify(
        {
          sessionId: TEST_SESSION_ID,
          local: {
            apiUrl: `http://127.0.0.1:${testServer.port}`,
            sourcePages: [`http://127.0.0.1:${testServer.port}/season`],
            ingestToken: "local-token-secret",
            healthchecksUrl: `http://127.0.0.1:${testServer.port}/hc`,
            reportCommand: ["mock-reporter"],
          },
        },
        null,
        2,
      ),
    );

    const runnerChildScript = join(caseDir, "runner-child.ts");
    await writeFile(
      runnerChildScript,
      `import { appendFileSync } from "node:fs";
import { runNightly } from "${resolve(REPO_ROOT, "scripts/nightly.ts")}";

let initialReportDelivered = false;
let logLineDeliveredCalled = false;
let signalSent = false;
const fixedDate = new Date(2026, 10, 12, 6, 0, 0);

const injectedRunCommand = async (
  cmd: string,
  args: string[],
  _opts: { cwd: string; env: Record<string, string | undefined>; signal?: AbortSignal },
) => {
  if (cmd === "git" || (args[0] === "install" && args[1] === "--frozen-lockfile")) {
    return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
  }
  if (cmd === "pdftotext") {
    return { exitCode: 0, signal: null, stdout: "pdftotext version 26.10.0\\n", stderr: "", timedOut: false };
  }
  if (args[0] === "run" && args[1] === "ingest") {
    return {
      exitCode: 0,
      signal: null,
      stdout: [
        JSON.stringify({ kind: "booklet", sha256: "a".repeat(64), problems: 0 }),
        JSON.stringify({
          ingested: 1,
          skipped: 0,
          unsupported: 0,
          deferred: 0,
          failed: 0,
          candidatesInserted: 0,
          rowsWritten: 0,
        }),
      ].join("\\n") + "\\n",
      stderr: "",
      timedOut: false,
    };
  }
  if (cmd === "mock-reporter") {
    appendFileSync(${JSON.stringify(reportsLogFile)}, JSON.stringify(args) + "\\n");
    initialReportDelivered = true;
    return { exitCode: 0, signal: null, stdout: "", stderr: "", timedOut: false };
  }
  throw new Error("Unexpected command: " + cmd + " " + args.join(" "));
};

const code = await runNightly(["--local"], {
  homeDir: ${JSON.stringify(caseHome)},
  repoDir: ${JSON.stringify(REPO_ROOT)},
  now: () => {
    if (initialReportDelivered && !logLineDeliveredCalled) {
      logLineDeliveredCalled = true;
    } else if (initialReportDelivered && logLineDeliveredCalled && !signalSent) {
      signalSent = true;
      process.kill(process.pid, "SIGTERM");
    }
    return fixedDate;
  },
  runCommand: injectedRunCommand,
  hardLimitMs: 10000,
  cleanupReserveMs: 5000,
  healthTimeoutMs: 2000,
  healthPollIntervalMs: 100,
});
process.exit(code);
`,
    );

    let runnerChild: ChildProcess | undefined;
    try {
      runnerChild = spawn(process.execPath, [runnerChildScript], {
        stdio: ["ignore", "pipe", "pipe"],
      });

      const stdoutChunks: Buffer[] = [];
      runnerChild.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));

      const { promise: exitPromise, resolve: resolveExit } = Promise.withResolvers<number | null>();
      runnerChild.on("close", (code) => resolveExit(code));
      const exitCode = await exitPromise;

      const stdoutOutput = Buffer.concat(stdoutChunks).toString("utf8");

      expect(exitCode).toBe(1);
      expect(stdoutOutput.trim().startsWith("failed")).toBe(true);
      expect(stdoutOutput).not.toContain("completed");

      const state = await loadNightlyState(statePath);
      expect(state).not.toBeNull();
      expect(state?.attempts).toBe(1);
      expect(state?.date).toBe("2026-11-12");
      expect(state?.lastAttemptHour).toBe(6);
      expect(state?.lastOutcome).toBe("failed");
      expect(state?.succeeded).toBe(false);

      const nextHour = new Date(2026, 10, 12, 7, 0, 0);
      const eligibility = evaluateEligibility(state, nextHour, "clock");
      expect(eligibility.eligible).toBe(true);

      const reportLines = readFileSync(reportsLogFile, "utf8").trim().split("\n").filter(Boolean);
      expect(reportLines.length).toBe(2);

      const lastReport = JSON.parse(reportLines[1]) as string[];
      expect(lastReport).toContain("--outcome");
      expect(lastReport[lastReport.indexOf("--outcome") + 1]).toBe("failed");

      const summaryIdx = lastReport.indexOf("--summary");
      expect(summaryIdx).toBeGreaterThanOrEqual(0);
      const summary = lastReport[summaryIdx + 1];
      expect(summary).toContain("stored");
      expect(summary).toContain("skipped");
      expect(summary).toContain("unsupported");
      expect(summary).toContain("deferred");
      expect(summary).toContain("failed");
      expect(summary).toContain("candidate pairs added");
      expect(summary).toContain("0 problems");

      const detailsIdx = lastReport.indexOf("--details");
      expect(detailsIdx).toBeGreaterThanOrEqual(0);
      const detailsPath = lastReport[detailsIdx + 1];
      expect(detailsPath.startsWith("/")).toBe(true);
      expect(existsSync(detailsPath)).toBe(true);

      expect(pings.length).toBeGreaterThanOrEqual(1);
      expect(pings[pings.length - 1]).toBe("/hc/fail");

      expect(existsSync(lockPath)).toBe(false);
    } finally {
      if (runnerChild?.pid) {
        try {
          process.kill(runnerChild.pid, "SIGKILL");
        } catch {}
      }
      testServer.stop(true);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("real --schedule subprocess exits under 5s while detached child completes and writes report", async () => {
    // Prepare isolated bare origin and clean checkout repo (CI-safe offline bun.lock + pdftotext shim)
    const bareOrigin = join(tempRoot, "origin.git");
    const repoDir = join(tempRoot, "checkout");
    const shimBinDir = join(tempRoot, "bin");
    const reportOutPath = join(tempRoot, "reports.jsonl");

    await mkdir(repoDir, { recursive: true });
    await mkdir(join(repoDir, "scripts"), { recursive: true });
    await mkdir(join(repoDir, "ingest"), { recursive: true });
    await mkdir(join(repoDir, "localpkg"), { recursive: true });
    await mkdir(shimBinDir, { recursive: true });

    // Create temporary PATH pdftotext shim for this orchestration test only
    const shimPdf = join(shimBinDir, "pdftotext");
    await writeFile(shimPdf, '#!/bin/sh\necho "pdftotext version 26.10.0" >&2\nexit 0\n', "utf8");
    await chmod(shimPdf, 0o755);

    // Offline minimal package + bun.lock
    await writeFile(
      join(repoDir, "localpkg", "package.json"),
      JSON.stringify({ name: "localpkg", version: "1.0.0" }),
    );
    await writeFile(
      join(repoDir, "package.json"),
      JSON.stringify(
        {
          name: "nightly-schedule-test",
          private: true,
          type: "module",
          dependencies: { localpkg: "file:./localpkg" },
          scripts: { ingest: "bun ingest/index.ts" },
        },
        null,
        2,
      ),
    );
    const lockGen = Bun.spawnSync([process.execPath, "install"], {
      cwd: repoDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(lockGen.exitCode).toBe(0);

    await copyFile(join(REPO_ROOT, ".poppler-version"), join(repoDir, ".poppler-version"));
    await copyFile(
      join(REPO_ROOT, "scripts", "nightly.ts"),
      join(repoDir, "scripts", "nightly.ts"),
    );
    await copyFile(join(REPO_ROOT, "ingest", "http.ts"), join(repoDir, "ingest", "http.ts"));
    // nightly.ts imports the shared budget module, which imports the club and name normalizers.
    await mkdir(join(repoDir, "src", "ingest"), { recursive: true });
    await mkdir(join(repoDir, "src", "match"), { recursive: true });
    await mkdir(join(repoDir, "src", "domain"), { recursive: true });
    for (const file of [
      "domain/province.ts",
      "ingest/budget.ts",
      "match/clubs.ts",
      "match/names.ts",
    ]) {
      await copyFile(join(REPO_ROOT, "src", file), join(repoDir, "src", file));
    }

    // Controlled ingest child in the temp repo that waits on the test server gate before returning summary
    // nightly.ts imports `notPdfOverBound` from it, so the stub exports one and runs only as main.
    const controlledIngest = `
export const notPdfOverBound = () => false;
if (import.meta.main) {
  const args = process.argv.slice(2);
  const apiIdx = args.indexOf("--api-url");
  const apiUrl = args[apiIdx + 1];
  const res = await fetch(new URL("/controlled-ingest", apiUrl));
  const text = await res.text();
  process.stdout.write(text);
  process.exit(res.ok ? 0 : 1);
}
`;
    await writeFile(join(repoDir, "ingest", "index.ts"), controlledIngest, "utf8");

    // Local reporter script
    const reporterScript = join(tempRoot, "mock-reporter.ts");
    await writeFile(
      reporterScript,
      `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const out = {};
for (let i = 0; i < args.length; i += 2) out[args[i].slice(2)] = args[i + 1];
appendFileSync(${JSON.stringify(reportOutPath)}, JSON.stringify(out) + "\\n");
`,
      "utf8",
    );

    const runGit = (args: string[], cwd = repoDir) => {
      const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${r.stderr.toString()}`);
      }
    };
    runGit(["init", "--bare", bareOrigin], tempRoot);
    runGit(["init", "-b", "main"]);
    runGit(["config", "user.email", "test@example.com"]);
    runGit(["config", "user.name", "Test"]);
    runGit(["add", "."]);
    runGit(["commit", "-m", "initial"]);
    runGit(["remote", "add", "origin", bareOrigin]);
    runGit(["push", "-u", "origin", "main"]);

    // Controllable stub server
    const ingestStarted = Promise.withResolvers<void>();
    const ingestRelease = Promise.withResolvers<void>();
    const pings: string[] = [];
    const sha = "a".repeat(64);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/api/health") {
          return Response.json({ ok: true });
        }
        if (url.pathname === PUBLISH_PATH) return Response.json(EMPTY_PUBLISH_REPLY);
        if (url.pathname.startsWith("/hc")) {
          pings.push(url.pathname);
          return new Response("ok", { status: 200 });
        }
        if (url.pathname === "/controlled-ingest") {
          ingestStarted.resolve();
          await ingestRelease.promise;
          return new Response(
            `${JSON.stringify({ kind: "booklet", sha256: sha, problems: 0 })}\n${JSON.stringify({
              ingested: 1,
              skipped: 0,
              unsupported: 0,
              deferred: 0,
              failed: 0,
              candidatesInserted: 0,
              rowsWritten: 0,
            })}\n`,
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    await writeLocalConfig(homeDir, {
      apiUrl: `http://127.0.0.1:${server.port}`,
      sourcePages: [`http://127.0.0.1:${server.port}/season`],
      healthchecksUrl: `http://127.0.0.1:${server.port}/hc/sched`,
      reportCommand: [process.execPath, reporterScript],
    });

    const tz = computeMiddayTimezone();
    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      HOME: homeDir,
      PATH: `${shimBinDir}:${process.env.PATH ?? ""}`,
      TZ: tz,
      CHAT_SCHEDULE_TRIGGER: "clock",
    };

    const startMs = Date.now();
    const schedProc = Bun.spawn(
      [process.execPath, join(repoDir, "scripts", "nightly.ts"), "--schedule", "--local"],
      {
        cwd: repoDir,
        env: childEnv,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [schedStdout, schedStderr, schedExit] = await Promise.all([
      new Response(schedProc.stdout).text(),
      new Response(schedProc.stderr).text(),
      schedProc.exited,
    ]);
    const elapsedMs = Date.now() - startMs;

    expect(schedExit).toBe(0);
    expect(schedStderr).toBe("");
    expect(elapsedMs).toBeLessThan(5000);
    const trimmedOut = schedStdout.trim();
    expect(trimmedOut).toMatch(/^started [0-9a-f-]+ log=.+\.log$/);

    // Wait until detached child reaches controlled ingest (proving parent exited before child finished)
    await ingestStarted.promise;
    const lockPath = join(homeDir, ".config", "diveten-nightly", "run.lock");
    expect(existsSync(lockPath)).toBe(true);

    // A manual trigger while locked must start nothing and print skipped run in progress
    const manualLockedProc = Bun.spawn(
      [process.execPath, join(repoDir, "scripts", "nightly.ts"), "--schedule", "--local"],
      {
        cwd: repoDir,
        env: { ...childEnv, CHAT_SCHEDULE_TRIGGER: "manual" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [manualOut, manualExit] = await Promise.all([
      new Response(manualLockedProc.stdout).text(),
      manualLockedProc.exited,
    ]);
    expect(manualExit).toBe(0);
    expect(manualOut.trim()).toBe("skipped run in progress");

    // Release child and wait for report and lock release
    const finished = Promise.withResolvers<void>();
    const configDir = join(homeDir, ".config", "diveten-nightly");
    const watcher = watch(configDir, () => {
      if (!existsSync(lockPath) && existsSync(reportOutPath)) {
        finished.resolve();
      }
    });
    const waitTimeout = setTimeout(() => {
      finished.reject(new Error("Timed out waiting for detached nightly child to finish"));
    }, 10_000);
    ingestRelease.resolve();
    try {
      if (existsSync(lockPath) || !existsSync(reportOutPath)) {
        await finished.promise;
      }
    } finally {
      clearTimeout(waitTimeout);
      watcher.close();
    }
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(reportOutPath)).toBe(true);
    const reports = readFileSync(reportOutPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, string>);
    expect(reports).toHaveLength(1);
    expect(reports[0].job).toBe("diveten-nightly");
    expect(reports[0].outcome).toBe("update");
    expect(reports[0].summary).toContain(
      "1 stored; 0 skipped; 0 unsupported; 0 deferred; 0 failed; 0 candidate pairs added",
    );
    expect(reports[0].summary).toContain(`${sha} (0 problems)`);
    expect(pings).toEqual(["/hc/sched/start", "/hc/sched"]);

    const finalState = await loadNightlyState(
      join(homeDir, ".config", "diveten-nightly", "state.json"),
    );
    expect(finalState?.attempts).toBe(1);
    expect(finalState?.succeeded).toBe(true);
    expect(finalState?.lastOutcome).toBe("update");
  });
});
