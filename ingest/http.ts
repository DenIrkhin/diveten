export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000];
/**
 * Retries for the Worker calls that read much of D1. It refuses them as overloaded by what it
 * served over the last 10 seconds, so no retry comes sooner than that.
 */
export const D1_RETRY_DELAYS_MS: readonly number[] = [10_000, 20_000, 40_000];

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface HttpRetryOptions {
  fetch?: FetchLike;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  timeoutMs?: number;
  retryDelaysMs?: readonly number[];
  signal?: AbortSignal;
  safeUrl?: string;
  /**
   * When set, a 429 whose JSON `code` equals it throws `IngestDailyBudgetError` instead of the
   * generic retry. Pass it only for the Worker ingest mutations.
   */
  dailyBudgetCode?: string;
  /**
   * The request goes to a host behind Cloudflare Access: a 403, or a redirect rejected by
   * `redirect: "error"`, throws `AccessRefusedError`.
   */
  accessProtected?: boolean;
  /**
   * The request goes to the Worker, whose refusals say why in a JSON `error`: a 4xx that is not
   * retried ends its message with that text. The Worker's texts name no diver.
   */
  reportRefusal?: boolean;
}

export class NonRetriableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetriableError";
  }
}

export const ACCESS_CLIENT_ID_HEADER = "CF-Access-Client-Id";
export const ACCESS_CLIENT_SECRET_HEADER = "CF-Access-Client-Secret";

/** Cloudflare Access refused a request to an Access-protected host (403 or a login redirect). */
export class AccessRefusedError extends NonRetriableError {
  constructor(safeUrl: string) {
    super(
      `Cloudflare Access refused the request to ${safeUrl}: the service token is missing, wrong or expired`,
    );
    this.name = "AccessRefusedError";
  }
}

/** The Cloudflare Access service-token headers, or none when no token is set. */
export function accessServiceTokenHeaders(
  token: { clientId: string; clientSecret: string } | null,
): Record<string, string> {
  if (token === null) return {};
  return {
    [ACCESS_CLIENT_ID_HEADER]: token.clientId,
    [ACCESS_CLIENT_SECRET_HEADER]: token.clientSecret,
  };
}

/** The Worker answered 429 with its daily-write-budget code: an answered refusal, never retried. */
export class IngestDailyBudgetError extends NonRetriableError {
  constructor() {
    super("Worker daily ingest write budget reached");
    this.name = "IngestDailyBudgetError";
  }
}

/** Largest source HTML response read (2 MiB). */
export const MAX_HTML_BYTES = 2_097_152;
/** Largest source or stored PDF read (25 MiB, the Worker's raw upload limit). */
export const MAX_PDF_BYTES = 26_214_400;
/** Distinct season links accepted on one season index. */
export const MAX_SEASON_LINKS = 64;
/** Distinct eligible PDF links accepted on one source page. */
export const MAX_PDF_LINKS_PER_PAGE = 512;
/** Distinct eligible PDF links accepted across all source pages of one pass. */
export const MAX_PDF_LINKS_PER_PASS = 2048;

export type IntakeLimit =
  | "html-bytes"
  | "pdf-bytes"
  | "season-links"
  | "page-pdf-links"
  | "pass-pdf-links";

/** A source response or link list went over its intake limit: refused whole, never retried. */
export class IntakeLimitError extends NonRetriableError {
  readonly limit: IntakeLimit;

  constructor(limit: IntakeLimit, message: string) {
    super(message);
    this.name = "IntakeLimitError";
    this.limit = limit;
  }
}

export class HttpStatusError extends Error {
  readonly status: number;
  readonly retriable: boolean;

  constructor(status: number, safeUrl: string, retriable: boolean, reason = "") {
    super(`HTTP ${status} from ${safeUrl}${reason === "" ? "" : `: ${reason}`}`);
    this.name = "HttpStatusError";
    this.status = status;
    this.retriable = retriable;
  }
}

export class HttpTimeoutError extends Error {
  constructor(safeUrl: string, timeoutMs: number) {
    super(`Request to ${safeUrl} timed out after ${timeoutMs} ms`);
    this.name = "HttpTimeoutError";
  }
}

export function sanitizeUrlForError(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    parsed.username = "";
    parsed.password = "";
    return parsed.href;
  } catch {
    return "[invalid-url]";
  }
}

function getAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error(
    typeof signal?.reason === "string" && signal.reason.length > 0
      ? signal.reason
      : "The operation was aborted",
  );
  err.name = "AbortError";
  return err;
}

function isRedirectPolicyError(err: unknown): boolean {
  if (!(err instanceof TypeError)) return false;
  if ("code" in err && err.code === "UnexpectedRedirect") return true;
  return /redirect/i.test(err.message);
}

function makeSafeError(err: unknown, rawUrl: string, safeUrl: string): Error {
  const base = err instanceof Error ? err : new Error(String(err));
  if (rawUrl === safeUrl || !base.message.includes(rawUrl)) {
    return base;
  }
  const safeErr = new Error(base.message.replaceAll(rawUrl, safeUrl));
  safeErr.name = base.name;
  return safeErr;
}

export async function cancelResponseBody(res: Response): Promise<void> {
  if (!res.body || res.bodyUsed || res.body.locked) return;
  try {
    await res.body.cancel();
  } catch {
    // Ignore cancellation errors on discarded responses
  }
}

/**
 * Reads a response body of at most `maxBytes`. A digits-only `Content-Length` over the cap refuses
 * before any read; every delivered byte is counted either way. The first chunk that would pass the
 * cap cancels the stream and throws `refusal()`; no partial bytes are returned.
 */
export async function readCappedBytes(
  res: Response,
  maxBytes: number,
  refusal: () => IntakeLimitError,
): Promise<Uint8Array> {
  const declared = res.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    await cancelResponseBody(res);
    throw refusal();
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw refusal();
      }
      total += value.byteLength;
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream already closed.
    }
  }
  if (chunks.length === 1) return chunks[0];
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(getAbortError(signal));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const onAbort = () => {
    clearTimeout(timer);
    reject(getAbortError(signal));
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
}

function combineSignals(
  signalA: AbortSignal | null | undefined,
  signalB: AbortSignal | undefined,
): { signal?: AbortSignal; cleanup: () => void } {
  if (!signalA && !signalB) {
    return { signal: undefined, cleanup: () => {} };
  }
  if (signalA && !signalB) {
    return { signal: signalA, cleanup: () => {} };
  }
  if (!signalA && signalB) {
    return { signal: signalB, cleanup: () => {} };
  }
  // Both present: signalA and signalB are both defined here
  const a = signalA as AbortSignal;
  const b = signalB as AbortSignal;
  const controller = new AbortController();
  if (a.aborted) {
    controller.abort(getAbortError(a));
    return { signal: controller.signal, cleanup: () => {} };
  }
  if (b.aborted) {
    controller.abort(getAbortError(b));
    return { signal: controller.signal, cleanup: () => {} };
  }
  const onAbortA = () => controller.abort(getAbortError(a));
  const onAbortB = () => controller.abort(getAbortError(b));
  a.addEventListener("abort", onAbortA, { once: true });
  b.addEventListener("abort", onAbortB, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      a.removeEventListener("abort", onAbortA);
      b.removeEventListener("abort", onAbortB);
    },
  };
}

/** Most of a Worker refusal's `error` text a message carries. */
const MAX_REFUSAL_CHARS = 300;

/** The `error` text of a Worker refusal; empty when the body carries none. */
async function refusalText(res: Response): Promise<string> {
  try {
    const { error } = (await res.json()) as { error?: unknown };
    return typeof error === "string" ? error.slice(0, MAX_REFUSAL_CHARS) : "";
  } catch {
    return "";
  }
}

export function parseJsonObject(text: string, context: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new NonRetriableError(
      `${context}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new NonRetriableError(`${context}: expected JSON object`);
  }
  return parsed as Record<string, unknown>;
}

const refusedBeforeWrite = new WeakSet<Error>();

/**
 * True for the error of a request refused before any write: every attempt was answered, each with a
 * status under 500 or an Access refusal. A timeout, a lost connection or a 5xx at any attempt
 * leaves what was written unknown.
 */
export function wroteNothing(err: unknown): boolean {
  return err instanceof Error && refusedBeforeWrite.has(err);
}

export async function requestWithRetry<T>(
  url: string,
  init: RequestInit,
  consume: (res: Response) => Promise<T>,
  options: HttpRetryOptions = {},
): Promise<T> {
  const safeUrl = options.safeUrl ?? sanitizeUrlForError(url);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const fetchFn: FetchLike = options.fetch ?? globalThis.fetch;
  const sleepFn = options.sleep ?? sleepWithSignal;

  const { signal: externalSignal, cleanup: cleanupCombined } = combineSignals(
    init.signal,
    options.signal,
  );

  // Set once an attempt ends with anything but a refusal: it may have written.
  let mayHaveWritten = false;

  try {
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
      if (externalSignal?.aborted) {
        throw getAbortError(externalSignal);
      }

      const attemptController = new AbortController();
      let timedOut = false;
      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        attemptController.abort(new HttpTimeoutError(safeUrl, timeoutMs));
      }, timeoutMs);

      const onExternalAbort = () => {
        attemptController.abort(getAbortError(externalSignal));
      };
      externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

      let response: Response | undefined;
      try {
        const attemptInit: RequestInit = {
          ...init,
          headers: init.headers ? new Headers(init.headers) : undefined,
          signal: attemptController.signal,
        };
        response = await fetchFn(url, attemptInit);

        if (options.accessProtected && response.status === 403) {
          await cancelResponseBody(response);
          throw new AccessRefusedError(safeUrl);
        }

        if (response.status === 429 && options.dailyBudgetCode !== undefined) {
          let code: unknown;
          try {
            code = parseJsonObject(await response.text(), "Ingest refusal response").code;
          } catch {
            code = undefined;
          }
          if (code === options.dailyBudgetCode) {
            throw new IngestDailyBudgetError();
          }
          // Some other 429 (or an unreadable body): the generic retry below handles it.
        }

        if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
          await cancelResponseBody(response);
          throw new HttpStatusError(response.status, safeUrl, true);
        }

        if (response.status >= 400 && response.status < 500) {
          const reason = options.reportRefusal ? await refusalText(response) : "";
          await cancelResponseBody(response);
          throw new HttpStatusError(response.status, safeUrl, false, reason);
        }

        return await consume(response);
      } catch (err) {
        if (response) {
          await cancelResponseBody(response);
        }

        if (externalSignal?.aborted) {
          throw getAbortError(externalSignal);
        }

        const nonRetriable =
          !timedOut &&
          ((err instanceof HttpStatusError && !err.retriable) ||
            err instanceof NonRetriableError ||
            err instanceof SyntaxError ||
            isRedirectPolicyError(err));

        const classified: Error = timedOut
          ? new HttpTimeoutError(safeUrl, timeoutMs)
          : options.accessProtected && isRedirectPolicyError(err)
            ? new AccessRefusedError(safeUrl)
            : makeSafeError(err, url, safeUrl);

        mayHaveWritten ||= !(
          classified instanceof AccessRefusedError ||
          (classified instanceof HttpStatusError && classified.status < 500)
        );

        if (nonRetriable || attempt >= retryDelaysMs.length) {
          if (!mayHaveWritten) refusedBeforeWrite.add(classified);
          throw classified;
        }

        await sleepFn(retryDelaysMs[attempt], externalSignal);
        if (externalSignal?.aborted) {
          throw getAbortError(externalSignal);
        }
      } finally {
        clearTimeout(timeoutTimer);
        externalSignal?.removeEventListener("abort", onExternalAbort);
      }
    }

    throw new Error(`Request to ${safeUrl} exhausted retries`);
  } finally {
    cleanupCombined();
  }
}
