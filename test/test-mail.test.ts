import { afterAll, beforeAll, expect, test } from "bun:test";
import { createTestWorker, type TestWorker } from "./helpers/worker.ts";

const TOKEN = "test-ingest-token";
let worker: TestWorker;

beforeAll(async () => {
  worker = await createTestWorker({ ingestToken: TOKEN });
});

afterAll(async () => {
  await worker?.dispose();
});

/** Runs email() on one message; the reply is 200, or 400 naming the reject reason. */
async function send(to: string, subject: string): Promise<{ status: number; reply: string }> {
  const raw = [
    "From: Cloudflare Access <noreply@notify.cloudflare.com>",
    `To: ${to}`,
    `Subject: ${subject}`,
    `Message-ID: <${crypto.randomUUID()}@example.com>`,
    "Content-Type: text/html; charset=utf-8",
    "",
    '<p>Your code is <b>123456</b>. <a href="https://example.com/login?c=1">Sign in</a></p>',
  ].join("\r\n");
  const query = new URLSearchParams({ from: "bounce@example.com", to });
  const response = await worker.fetch(`/cdn-cgi/local/email?${query}`, {
    method: "POST",
    body: raw,
  });
  return { status: response.status, reply: await response.text() };
}

const read = (token = TOKEN) =>
  worker.fetch("/api/ingest/test-mail", { headers: { authorization: `Bearer ${token}` } });

test("only the test address is accepted", async () => {
  expect((await send("other@diveten.com", "nope")).reply).toContain("Address not accepted");
  expect((await read()).status).toBe(404);
});

test("the newest message is read with the ingest token, and only five are kept", async () => {
  for (let i = 1; i <= 6; i++) {
    expect((await send("test@diveten.com", `code ${i}`)).status).toBe(200);
  }
  expect((await read("wrong")).status).toBe(401);
  const mail = (await (await read()).json()) as Record<string, string>;
  expect(mail.sender).toBe("noreply@notify.cloudflare.com");
  expect(mail.subject).toBe("code 6");
  expect(mail.text).toContain("123456");
  expect(mail.text).toContain('href="https://example.com/login?c=1"');
  const kept = await worker.db.prepare("SELECT count(*) AS n FROM test_mail").first("n");
  expect(kept).toBe(5);
});

test("mail older than an hour is gone", async () => {
  await worker.db.prepare("UPDATE test_mail SET received_at = received_at - 3600000").run();
  expect((await read()).status).toBe(404);
  const kept = await worker.db.prepare("SELECT count(*) AS n FROM test_mail").first("n");
  expect(kept).toBe(0);
});
