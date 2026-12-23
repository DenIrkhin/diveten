// The iOS app's sign-in handoff (api/v1/README.md, App sign-in).
//
// start: behind Access. The app sends a state and a PKCE challenge (the URL-safe SHA-256 of a
// secret verifier it keeps in memory). The Worker stores the verified Access token encrypted
// (AES-256-GCM, key derived from a fresh random code by HKDF), and redirects to the fixed HTTPS
// callback with the code and state in the URL fragment. A fragment is never sent to a server, so
// the code stays out of every log.
// exchange: public. The app presents the code and the verifier; one DELETE ... RETURNING checks the
// row id (SHA-256 of the code), the challenge derived from the verifier and the expiry, and
// consumes the row. A wrong verifier matches nothing and leaves the code unspent.
// callback: public static page shown if the universal link opens in a browser.
//
// The code is never stored (only its hash and the ciphertext keyed by it). The one log line, for a
// refused start, carries parameter names, never a value.

import { ADMIN_HEADERS } from "../admin/auth.ts";
import type { Bindings } from "../index.ts";

const CALLBACK_URL = "https://diveten.com/api/v1/app-sign-in/callback";
const CODE_TTL_MS = 60_000;
const MAX_EXCHANGE_BODY = 1024;
const KEY_INFO = "diveten-app-sign-in-key-v1";

const STATE = /^[0-9a-f]{64}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CODE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

async function deriveKey(code: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(code), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(KEY_INFO) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function json(request: Request, body: unknown, status: number): Response {
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
    status,
    headers: { ...ADMIN_HEADERS, "referrer-policy": "no-referrer" },
  });
}

function textPage(request: Request, text: string, status: number): Response {
  return new Response(
    request.method === "HEAD" ? null : `<!doctype html><meta charset="utf-8"><p>${text}</p>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
        "content-security-policy": "default-src 'none'",
        "referrer-policy": "no-referrer",
      },
    },
  );
}

export async function handleAppSignInStart(
  request: Request,
  env: Bindings,
  auth: { token: string; expiresAt?: number },
): Promise<Response> {
  // Other parameters are ignored: the Access login redirect may add its own.
  const query = new URL(request.url).searchParams;
  const only = (name: string) => {
    const values = query.getAll(name);
    return values.length === 1 ? values[0] : undefined;
  };
  const state = only("state");
  const challenge = only("code_challenge");
  if (
    state === undefined ||
    challenge === undefined ||
    !STATE.test(state) ||
    !CHALLENGE.test(challenge) ||
    only("code_challenge_method") !== "S256"
  ) {
    const names = [...query.keys()].sort();
    console.log(`app sign-in start refused: ${JSON.stringify(names)}`);
    return json(request, { error: "invalid_request", params: names }, 400);
  }

  const now = Date.now();
  const expiresAt =
    auth.expiresAt === undefined
      ? now + CODE_TTL_MS
      : Math.min(now + CODE_TTL_MS, auth.expiresAt * 1000);
  const code = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const id = hex(await sha256(encoder.encode(code)));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      await deriveKey(code),
      encoder.encode(auth.token),
    ),
  );

  await env.DB.batch([
    env.DB.prepare("DELETE FROM app_signin_code WHERE expires_at <= ?").bind(now),
    env.DB.prepare(
      "INSERT INTO app_signin_code (id, code_challenge, expires_at, nonce, ciphertext) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, challenge, expiresAt, base64Url(nonce), base64Url(ciphertext)),
  ]);

  return new Response(null, {
    status: 302,
    headers: {
      location: `${CALLBACK_URL}#code=${code}&state=${state}`,
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function handleAppSignInExchange(request: Request, env: Bindings): Promise<Response> {
  const invalid = () => json(request, { error: "invalid_request" }, 400);
  const mediaType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") return invalid();

  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_EXCHANGE_BODY) return invalid();
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return invalid();
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return invalid();
  const keys = Object.keys(body).sort();
  if (keys.length !== 2 || keys[0] !== "code" || keys[1] !== "code_verifier") return invalid();
  const { code, code_verifier: verifier } = body as Record<string, unknown>;
  if (
    typeof code !== "string" ||
    typeof verifier !== "string" ||
    !CODE.test(code) ||
    !VERIFIER.test(verifier)
  ) {
    return invalid();
  }

  const challenge = base64Url(await sha256(encoder.encode(verifier)));
  const id = hex(await sha256(encoder.encode(code)));
  const row = await env.DB.prepare(
    "DELETE FROM app_signin_code WHERE id = ? AND code_challenge = ? AND expires_at > ? RETURNING nonce, ciphertext",
  )
    .bind(id, challenge, Date.now())
    .first<{ nonce: string; ciphertext: string }>();
  if (!row) return json(request, { error: "invalid_grant" }, 400);

  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64Url(row.nonce) },
      await deriveKey(code),
      fromBase64Url(row.ciphertext),
    );
    return json(request, { token: new TextDecoder().decode(plain) }, 200);
  } catch {
    return json(request, { error: "invalid_grant" }, 400);
  }
}

export function handleAppSignInCallback(request: Request): Response {
  return textPage(request, "Open DiveTen to sign in.", 200);
}

export function legacyAppSignInGone(request: Request): Response {
  return textPage(
    request,
    "Mettez DiveTen à jour pour vous connecter. / Update DiveTen to sign in.",
    410,
  );
}
