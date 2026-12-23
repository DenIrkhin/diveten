// Mail to the project's test address, so an agent can read a Cloudflare Access one-time PIN.
// Email Routing hands test@diveten.com to the Worker's email() handler; the newest few messages
// stay in D1 for one hour and are read through GET /api/ingest/test-mail (worker/ingest.ts).

import PostalMime from "postal-mime";

const TEST_MAIL_ADDRESS = "test@diveten.com";
/** The `From` address of Access one-time PIN mail; its domain publishes DMARC `p=reject`. */
const ACCESS_SENDER = "noreply@notify.cloudflare.com";
const MAX_RAW_BYTES = 256 * 1024;
const KEPT_MESSAGES = 5;
const TTL_MS = 60 * 60 * 1000;

export interface TestMail {
  sender: string;
  subject: string;
  text: string;
  receivedAt: string;
}

export async function receiveTestMail(
  message: ForwardableEmailMessage,
  d1: D1Database,
): Promise<void> {
  if (message.to.toLowerCase() !== TEST_MAIL_ADDRESS) {
    message.setReject("Address not accepted");
    return;
  }
  if (message.rawSize > MAX_RAW_BYTES) {
    message.setReject("Message too large");
    return;
  }
  const mail = await PostalMime.parse(message.raw);
  // Only Access mail is kept, so nothing a stranger sends can hide the code or reach the reader.
  const sender = mail.from?.address?.toLowerCase();
  if (sender !== ACCESS_SENDER) {
    message.setReject("Sender not accepted");
    return;
  }
  const now = Date.now();
  await d1.batch([
    d1
      .prepare("INSERT INTO test_mail (sender, subject, text, received_at) VALUES (?1, ?2, ?3, ?4)")
      // A message with only an HTML part has no `text`; its markup is kept, code and links included.
      .bind(sender, mail.subject ?? "", mail.text || mail.html || "", now),
    d1
      .prepare(
        "DELETE FROM test_mail WHERE received_at <= ?1 OR id NOT IN (SELECT id FROM test_mail ORDER BY id DESC LIMIT ?2)",
      )
      .bind(now - TTL_MS, KEPT_MESSAGES),
  ]);
}

/** The newest message younger than an hour, else null; older rows are deleted on the way. */
export async function newestTestMail(d1: D1Database): Promise<TestMail | null> {
  await d1
    .prepare("DELETE FROM test_mail WHERE received_at <= ?1")
    .bind(Date.now() - TTL_MS)
    .run();
  const row = await d1
    .prepare("SELECT sender, subject, text, received_at FROM test_mail ORDER BY id DESC LIMIT 1")
    .first<{ sender: string; subject: string; text: string; received_at: number }>();
  if (!row) return null;
  return {
    sender: row.sender,
    subject: row.subject,
    text: row.text,
    receivedAt: new Date(row.received_at).toISOString(),
  };
}
