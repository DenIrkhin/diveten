import { afterEach, describe, expect, test } from "bun:test";
import {
  AccessRefusedError,
  DEFAULT_RETRY_DELAYS_MS,
  HttpStatusError,
  HttpTimeoutError,
  NonRetriableError,
  parseJsonObject,
  requestWithRetry,
  sleepWithSignal,
  wroteNothing,
} from "../ingest/http.ts";

describe("requestWithRetry HTTP helper", () => {
  let server: Bun.Server<unknown> | undefined;
  afterEach(() => {
    if (server) {
      server.stop(true);
      server = undefined;
    }
  });

  test("retries network errors with default 5s then 15s delays and succeeds on attempt 3", async () => {
    const delays: number[] = [];
    let attempts = 0;

    const result = await requestWithRetry(
      "https://example.test/booklet.pdf",
      { method: "GET" },
      async (res) => res.text(),
      {
        fetch: async () => {
          attempts++;
          if (attempts < 3) {
            throw new TypeError("ECONNRESET");
          }
          return new Response("ok-after-network-flaps", { status: 200 });
        },
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(attempts).toBe(3);
    expect(delays).toEqual([...DEFAULT_RETRY_DELAYS_MS]);
    expect(delays).toEqual([5000, 15000]);
    expect(result).toBe("ok-after-network-flaps");
  });

  test("retries 429 and 5xx, cancels discarded retry bodies, and replays request body", async () => {
    const statuses = [429, 503, 200];
    const observedBodies: string[] = [];
    const cancelledFlags: boolean[] = [];
    const delays: number[] = [];

    let call = 0;
    const bodyBytes = new TextEncoder().encode("replay-payload-bytes");

    const responseText = await requestWithRetry(
      "https://example.test/api/ingest/raw/abc",
      {
        method: "PUT",
        headers: { "content-type": "application/pdf" },
        body: bodyBytes,
      },
      async (res) => res.text(),
      {
        fetch: async (_url, init) => {
          const reqBody =
            init?.body instanceof Uint8Array
              ? new TextDecoder().decode(init.body)
              : String(init?.body);
          observedBodies.push(reqBody);

          const status = statuses[call++];
          if (status !== 200) {
            let cancelled = false;
            const stream = new ReadableStream({
              pull(controller) {
                controller.enqueue(new TextEncoder().encode("discard-me"));
              },
              cancel() {
                cancelled = true;
                cancelledFlags.push(true);
              },
            });
            // Keep response readable until cancel() runs
            const res = new Response(stream, { status });
            queueMicrotask(() => {
              if (!cancelled && res.body?.locked === false) {
                // cancellation is driven by requestWithRetry
              }
            });
            return res;
          }
          return new Response("stored", { status: 200 });
        },
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(call).toBe(3);
    expect(delays).toEqual([5000, 15000]);
    expect(observedBodies).toEqual([
      "replay-payload-bytes",
      "replay-payload-bytes",
      "replay-payload-bytes",
    ]);
    expect(cancelledFlags).toEqual([true, true]);
    expect(responseText).toBe("stored");
  });

  test("a refused Worker write says why; another host's body stays out of the message", async () => {
    const error = "Event judges must be a positive integer or null";
    for (const [reportRefusal, said] of [
      [true, `: ${error}`],
      [false, ""],
    ] as const) {
      await expect(
        requestWithRetry(
          "https://example.test/api/ingest",
          { method: "POST" },
          async (res) => res.text(),
          { fetch: async () => Response.json({ error }, { status: 400 }), reportRefusal },
        ),
      ).rejects.toThrow(new Error(`HTTP 400 from https://example.test/api/ingest${said}`));
    }
  });

  test("only a request refused at every attempt is known to have written nothing", async () => {
    const outcomes: Array<[Array<number | "lost">, boolean]> = [
      [[400], true],
      [[403], true],
      [[429, 429], true],
      [[503, 400], false],
      [["lost", 409], false],
      [[500, 500], false],
    ];
    for (const [answers, nothing] of outcomes) {
      let attempt = 0;
      const err = await requestWithRetry(
        "https://example.test/api/ingest",
        { method: "POST" },
        async (res) => res.text(),
        {
          accessProtected: true,
          retryDelaysMs: [0],
          fetch: async () => {
            const answer = answers[attempt++];
            if (answer === "lost") throw new TypeError("Unable to connect");
            return new Response("no", { status: answer });
          },
        },
      ).catch((error: unknown) => error);

      expect([answers, wroteNothing(err)]).toEqual([answers, nothing]);
    }
  });

  test("attempts non-429 4xx only once and includes status and non-secret URL in error", async () => {
    for (const status of [400, 401, 403, 404]) {
      let attempts = 0;
      let slept = false;

      let caught: unknown;
      try {
        await requestWithRetry(
          "https://user:secret-pass@example.test/booklet.pdf",
          { method: "GET" },
          async (res) => res.text(),
          {
            fetch: async () => {
              attempts++;
              return new Response("nope", { status });
            },
            sleep: async () => {
              slept = true;
            },
          },
        );
      } catch (err) {
        caught = err;
      }

      expect(attempts).toBe(1);
      expect(slept).toBe(false);
      expect(caught).toBeInstanceOf(HttpStatusError);
      const err = caught as HttpStatusError;
      expect(err.status).toBe(status);
      expect(err.message).toContain(`HTTP ${status}`);
      expect(err.message).toContain("https://example.test/booklet.pdf");
      expect(err.message).not.toContain("secret-pass");
    }
  });

  test("counts body-read timeout inside attempt and retries once", async () => {
    let hits = 0;
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        hits++;
        if (hits === 1) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              controller.enqueue(new TextEncoder().encode("partial-"));
              // Never closes on first hit -> triggers body-read timeout
            },
          });
          return new Response(stream, { status: 200 });
        }
        return new Response("complete-body", { status: 200 });
      },
    });

    try {
      const delays: number[] = [];
      const text = await requestWithRetry(
        `http://127.0.0.1:${server.port}/slow-body`,
        { method: "GET" },
        async (res) => res.text(),
        {
          timeoutMs: 40,
          retryDelaysMs: [5, 5],
          sleep: async (ms) => {
            delays.push(ms);
          },
        },
      );

      expect(hits).toBe(2);
      expect(delays).toEqual([5]);
      expect(text).toBe("complete-body");
    } finally {
      try {
        streamController?.close();
      } catch {}
    }

    // All attempts timing out rejects with HttpTimeoutError
    let stallHits = 0;
    const stallServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        stallHits++;
        const stream = new ReadableStream<Uint8Array>({
          start() {},
        });
        return new Response(stream, { status: 200 });
      },
    });
    try {
      await expect(
        requestWithRetry(
          `http://127.0.0.1:${stallServer.port}/always-stalls`,
          { method: "GET" },
          async (res) => res.text(),
          {
            timeoutMs: 20,
            retryDelaysMs: [1, 1],
          },
        ),
      ).rejects.toBeInstanceOf(HttpTimeoutError);
      expect(stallHits).toBe(3);
    } finally {
      stallServer.stop(true);
    }
  });

  test("external abort stops in-flight request and backoff immediately without retry", async () => {
    // 1. Abort during backoff sleep
    const controller = new AbortController();
    let attempts = 0;
    const sleepStarted = Promise.withResolvers<void>();

    const reqPromise = requestWithRetry(
      "https://example.test/flaky",
      { method: "GET" },
      async (res) => res.text(),
      {
        signal: controller.signal,
        retryDelaysMs: [60_000, 60_000],
        fetch: async () => {
          attempts++;
          return new Response("err", { status: 503 });
        },
        sleep: async (ms, signal) => {
          sleepStarted.resolve();
          return sleepWithSignal(ms, signal);
        },
      },
    );

    await sleepStarted.promise;
    controller.abort(new Error("user cancelled"));

    await expect(reqPromise).rejects.toThrow("user cancelled");
    expect(attempts).toBe(1);

    // 2. Abort during active fetch
    const controller2 = new AbortController();
    let attempts2 = 0;
    const fetchStarted = Promise.withResolvers<void>();

    const reqPromise2 = requestWithRetry(
      "https://example.test/slow",
      { method: "GET", signal: controller2.signal },
      async (res) => res.text(),
      {
        retryDelaysMs: [5, 5],
        fetch: async (_url, init) => {
          attempts2++;
          fetchStarted.resolve();
          const p = Promise.withResolvers<Response>();
          init?.signal?.addEventListener("abort", () => {
            p.reject(new Error("aborted"));
          });
          return p.promise;
        },
      },
    );

    await fetchStarted.promise;
    controller2.abort(new Error("cancelled in flight"));
    await expect(reqPromise2).rejects.toThrow("cancelled in flight");
    expect(attempts2).toBe(1);
  });

  test("does not retry JSON parse errors, NonRetriableError, or redirect policy rejections", async () => {
    let jsonHits = 0;
    await expect(
      requestWithRetry(
        "https://example.test/bad-json",
        { method: "GET" },
        async (res) => {
          const text = await res.text();
          return parseJsonObject(text, "Bad JSON test");
        },
        {
          retryDelaysMs: [1, 1],
          fetch: async () => {
            jsonHits++;
            return new Response("{not-json", { status: 200 });
          },
        },
      ),
    ).rejects.toBeInstanceOf(NonRetriableError);
    expect(jsonHits).toBe(1);

    let syntaxHits = 0;
    await expect(
      requestWithRetry(
        "https://example.test/syntax",
        { method: "GET" },
        async (res) => JSON.parse(await res.text()),
        {
          retryDelaysMs: [1, 1],
          fetch: async () => {
            syntaxHits++;
            return new Response("{", { status: 200 });
          },
        },
      ),
    ).rejects.toBeInstanceOf(SyntaxError);
    expect(syntaxHits).toBe(1);

    // Redirect policy error on real Bun fetch(redirect: "error")
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1/elsewhere" },
        });
      },
    });
    let redirectAttempts = 0;
    await expect(
      requestWithRetry(
        `http://127.0.0.1:${server.port}/redirect`,
        { redirect: "error" },
        async (res) => res.text(),
        {
          retryDelaysMs: [1, 1],
          fetch: async (url, init) => {
            redirectAttempts++;
            return fetch(url, init);
          },
        },
      ),
    ).rejects.toThrow();
    expect(redirectAttempts).toBe(1);
  });

  test("Access service token: a 403 from an Access-protected host is explained, once, without the option it stays HTTP 403", async () => {
    let accessHits = 0;
    const refused = await requestWithRetry(
      "https://api.example.test/api/health",
      { method: "GET", redirect: "error" },
      async (res) => res.text(),
      {
        retryDelaysMs: [1, 1],
        accessProtected: true,
        fetch: async () => {
          accessHits++;
          return new Response("Forbidden", { status: 403 });
        },
      },
    ).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(AccessRefusedError);
    expect((refused as Error).message).toContain("Cloudflare Access refused");
    expect((refused as Error).message).toContain("service token is missing, wrong or expired");
    expect(accessHits).toBe(1);

    let plainHits = 0;
    const plain = await requestWithRetry(
      "https://api.example.test/api/health",
      { method: "GET", redirect: "error" },
      async (res) => res.text(),
      {
        retryDelaysMs: [1, 1],
        fetch: async () => {
          plainHits++;
          return new Response("Forbidden", { status: 403 });
        },
      },
    ).catch((err: unknown) => err);
    expect(plain).toBeInstanceOf(HttpStatusError);
    expect(plain).not.toBeInstanceOf(AccessRefusedError);
    expect((plain as HttpStatusError).status).toBe(403);
    expect(plainHits).toBe(1);
    process.stdout.write(
      `CHECK A5 http 403 accessProtected=${(refused as Error).name} attempts=${accessHits} message="${(refused as Error).message}" plain=${(plain as Error).name} status=${(plain as HttpStatusError).status} attempts=${plainHits}\n`,
    );
  });

  test("Access service token: a redirect to the Access login is explained, once, without the option it stays the redirect-policy error", async () => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(null, {
          status: 302,
          headers: { location: "/cdn-cgi/access/login/x" },
        });
      },
    });
    const url = `http://127.0.0.1:${server.port}/api/health`;
    let accessAttempts = 0;
    const refused = await requestWithRetry(url, { redirect: "error" }, async (res) => res.text(), {
      retryDelaysMs: [1, 1],
      accessProtected: true,
      fetch: async (input, init) => {
        accessAttempts++;
        return fetch(input, init);
      },
    }).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(AccessRefusedError);
    expect((refused as Error).message).toContain("Cloudflare Access refused");
    expect((refused as Error).message).toContain("service token is missing, wrong or expired");
    expect(accessAttempts).toBe(1);

    let plainAttempts = 0;
    const plain = await requestWithRetry(url, { redirect: "error" }, async (res) => res.text(), {
      retryDelaysMs: [1, 1],
      fetch: async (input, init) => {
        plainAttempts++;
        return fetch(input, init);
      },
    }).catch((err: unknown) => err);
    expect(plain).toBeInstanceOf(TypeError);
    expect(plain).not.toBeInstanceOf(AccessRefusedError);
    expect((plain as Error).message).not.toContain("Cloudflare Access");
    expect(plainAttempts).toBe(1);
    process.stdout.write(
      `CHECK A5 http redirect accessProtected=${(refused as Error).name} attempts=${accessAttempts} message="${(refused as Error).message}" plain=${(plain as Error).name} attempts=${plainAttempts}\n`,
    );
  });

  test("redacts secret URLs via safeUrl when fetch fails", async () => {
    const secretHcUrl = "https://hc-ping.com/super-secret-uuid-1234";
    let caughtMessage = "";
    try {
      await requestWithRetry(secretHcUrl, { method: "GET" }, async (res) => res.text(), {
        safeUrl: "Healthchecks endpoint",
        retryDelaysMs: [],
        fetch: async () => {
          throw new TypeError(`Unable to connect to ${secretHcUrl}`);
        },
      });
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err);
    }
    expect(caughtMessage).toContain("Healthchecks endpoint");
    expect(caughtMessage).not.toContain("super-secret-uuid-1234");
  });

  test("bare origin 404 is not retried and exposes HTTP status and safe URL", async () => {
    let fetchCalls = 0;
    const sleeps: number[] = [];
    let thrownError: unknown;

    try {
      await requestWithRetry("https://retry.example.test", {}, async (res) => res.text(), {
        retryDelaysMs: [1, 2],
        fetch: async () => {
          fetchCalls++;
          return new Response("Not Found", { status: 404 });
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      });
    } catch (err) {
      thrownError = err;
    }

    expect(fetchCalls).toBe(1);
    expect(sleeps.length).toBe(0);
    expect(thrownError).toBeInstanceOf(Error);
    const msg = (thrownError as Error).message;
    expect(msg).toContain("404");
    expect(msg).toContain("https://retry.example.test");
  });

  test("credential-bearing URL in NonRetriableError is not retried and redacts credentials", async () => {
    const rawUrl = "https://user:secret-pass@example.test/api";
    let fetchCalls = 0;
    const sleeps: number[] = [];
    let thrownError: unknown;

    try {
      await requestWithRetry(
        rawUrl,
        {},
        async () => {
          throw new NonRetriableError(`Custom failure for ${rawUrl}`);
        },
        {
          retryDelaysMs: [1, 2],
          fetch: async () => {
            fetchCalls++;
            return new Response("ok", { status: 200 });
          },
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      );
    } catch (err) {
      thrownError = err;
    }

    expect(fetchCalls).toBe(1);
    expect(sleeps.length).toBe(0);
    expect(thrownError).toBeInstanceOf(Error);
    const msg = (thrownError as Error).message;
    expect(msg).not.toContain("user");
    expect(msg).not.toContain("secret-pass");
    expect(msg).toContain("https://example.test/api");
  });
});
