// DiveTen's own sign-in (worker/signin): a test issuer plays Apple and Google. The Worker reads the
// providers' public keys through Miniflare's outbound service, so nothing leaves this machine.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { exportJWK, generateKeyPair, type KeyLike, SignJWT } from "jose";
import {
  createTestJwtIssuer,
  createTestWorker,
  resetWorkerBundleCache,
  type TestJwtIssuer,
  type TestWorker,
  type TestWorkerOptions,
} from "./helpers/worker.ts";

const COM = "https://diveten.com";
const OLD = "https://diveten.i-den.click";
const SECRET = "test-session-secret-of-at-least-32-characters";
const SESSION = "__Host-diveten-session";
const FLOW = "__Host-diveten-signin";
const EMAIL = "parent@example.com";
const STATE = "0123456789abcdef".repeat(4);

type Provider = "apple" | "google";

const PROVIDERS: Record<
  Provider,
  { issuer: string; keys: string; clientId: string; authorize: string; scope: string }
> = {
  apple: {
    issuer: "https://appleid.apple.com",
    keys: "https://appleid.apple.com/auth/keys",
    clientId: "com.example.diveten.web",
    authorize: "https://appleid.apple.com/auth/authorize",
    scope: "email",
  },
  google: {
    issuer: "https://accounts.google.com",
    keys: "https://www.googleapis.com/oauth2/v3/certs",
    clientId: "diveten-test.apps.googleusercontent.com",
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    scope: "openid email",
  },
};

let providerKey: KeyLike;
let strangerKey: KeyLike;
let jwks: { keys: unknown[] };

beforeAll(async () => {
  resetWorkerBundleCache();
  const pair = await generateKeyPair("RS256");
  providerKey = pair.privateKey;
  strangerKey = (await generateKeyPair("RS256")).privateKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }] };
});

function signInWorker(options: TestWorkerOptions): Promise<TestWorker> {
  return createTestWorker({
    sessionSecret: SECRET,
    appleClientId: PROVIDERS.apple.clientId,
    googleClientId: PROVIDERS.google.clientId,
    outbound: (url) => (Object.values(PROVIDERS).some((p) => p.keys === url) ? jwks : undefined),
    ...options,
  });
}

interface Claims {
  iss?: string;
  aud?: string;
  nonce?: string;
  exp?: number;
  key?: KeyLike;
}

function idToken(provider: Provider, claims: Claims): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email: EMAIL, nonce: claims.nonce })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(claims.iss ?? PROVIDERS[provider].issuer)
    .setAudience(claims.aud ?? PROVIDERS[provider].clientId)
    .setSubject("account-1")
    .setIssuedAt(now - 30)
    .setExpirationTime(claims.exp ?? now + 300)
    .sign(claims.key ?? providerKey);
}

/** Asks the test Worker as `host`, never following a redirect. */
async function ask(worker: TestWorker, path: string, init: RequestInit = {}, host = COM) {
  const headers = new Headers(init.headers);
  headers.set("host", new URL(host).host);
  headers.set("x-forwarded-proto", "https");
  const res = await fetch(new URL(path, worker.url), { ...init, headers, redirect: "manual" });
  return {
    status: res.status,
    location: res.headers.get("location"),
    cookies: res.headers.getSetCookie(),
    body: await res.text(),
  };
}

const cookieValue = (cookies: string[], name: string) =>
  cookies
    .find((c) => c.startsWith(`${name}=`))
    ?.split(";")[0]
    .slice(name.length + 1);

/** Taps one provider's button: what the Worker sends to the provider, and the flow cookie. */
async function start(worker: TestWorker, provider: Provider, next?: string) {
  const query = next === undefined ? "" : `?next=${encodeURIComponent(next)}`;
  const res = await ask(worker, `/signin/${provider}${query}`);
  expect(res.status).toBe(302);
  const target = new URL(res.location as string);
  return {
    target,
    state: target.searchParams.get("state") as string,
    nonce: target.searchParams.get("nonce") as string,
    cookie: `${FLOW}=${cookieValue(res.cookies, FLOW)}`,
    setCookie: res.cookies.join("\n"),
  };
}

/** The provider's cross-site POST back to the Worker. */
function answer(
  worker: TestWorker,
  provider: Provider,
  form: Record<string, string>,
  cookie?: string,
  host = COM,
) {
  return ask(
    worker,
    `/signin/${provider}/callback`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "sec-fetch-site": "cross-site",
        ...(cookie && { cookie }),
      },
      body: new URLSearchParams(form).toString(),
    },
    host,
  );
}

async function signIn(worker: TestWorker, provider: Provider, next?: string) {
  const flow = await start(worker, provider, next);
  const token = await idToken(provider, { nonce: flow.nonce });
  const res = await answer(worker, provider, { state: flow.state, id_token: token }, flow.cookie);
  const session = cookieValue(res.cookies, SESSION) as string;
  return { res, session, cookie: `${SESSION}=${session}` };
}

describe("own sign-in, switch on", () => {
  let access: TestJwtIssuer;
  let worker: TestWorker;

  beforeAll(async () => {
    access = await createTestJwtIssuer("site-aud");
    worker = await signInWorker({
      signinMode: "own",
      accessIssuer: access.issuer,
      accessAud: access.audience,
      ownerEmail: EMAIL,
    });
  });

  afterAll(async () => {
    access.close();
    await worker.dispose();
  });

  test("signed out: pages open /signin, files and data answer 401", async () => {
    const page = await ask(worker, "/meets?q=a&sort=name");
    expect(page.status).toBe(302);
    expect(page.location).toBe(`/signin?next=${encodeURIComponent("/meets?q=a&sort=name")}`);
    for (const path of ["/athletes/index.json", "/app.js", "/sw.js", "/api/v1/info"]) {
      expect((await ask(worker, path)).status).toBe(401);
    }
  });

  test("an Access token no longer opens the site", async () => {
    const headers = { "cf-access-jwt-assertion": await access.signToken({ email: EMAIL }) };
    expect((await ask(worker, "/meets", { headers })).status).toBe(302);
    expect((await ask(worker, "/api/v1/info", { headers })).status).toBe(401);
  });

  test.each(["apple", "google"] as const)("%s signs a browser in", async (provider) => {
    const flow = await start(worker, provider, "/meets");
    const expected = PROVIDERS[provider];
    expect(`${flow.target.origin}${flow.target.pathname}`).toBe(expected.authorize);
    expect(flow.target.searchParams.get("client_id")).toBe(expected.clientId);
    expect(flow.target.searchParams.get("redirect_uri")).toBe(
      `https://diveten.com/signin/${provider}/callback`,
    );
    expect(flow.target.searchParams.get("response_mode")).toBe("form_post");
    expect(flow.target.searchParams.get("response_type")).toContain("id_token");
    expect(flow.target.searchParams.get("scope")).toBe(expected.scope);
    // The answer is a cross-site POST: a Lax cookie would not come with it.
    expect(flow.setCookie).toContain("SameSite=None");
    expect(flow.setCookie).toContain("Secure");
    expect(flow.setCookie).toContain("HttpOnly");

    const { res, cookie } = await signIn(worker, provider, "/meets");
    expect(res.status).toBe(303);
    expect(res.location).toBe("/meets");
    expect(res.cookies.find((c) => c.startsWith(`${SESSION}=`))).toContain(
      "HttpOnly; Secure; SameSite=Lax",
    );
    expect((await ask(worker, "/meets", { headers: { cookie } })).status).toBe(200);
    const settings = await ask(worker, "/settings", { headers: { cookie } });
    expect(settings.body).toContain('href="/signout"');
  });

  test("the installed app's flow: start, sign in, exchange, then the header", async () => {
    const verifier = "v".repeat(43);
    const challenge = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ).toString("base64url");
    const startPath = `/api/v1/app-sign-in/start?state=${STATE}&code_challenge=${challenge}&code_challenge_method=S256`;

    const signedOut = await ask(worker, startPath);
    expect(signedOut.status).toBe(302);
    const next = new URL(signedOut.location as string, COM).searchParams.get("next") as string;
    expect(next).toBe(startPath);

    const { res, cookie } = await signIn(worker, "apple", next);
    expect(res.location).toBe(startPath);
    const started = await ask(worker, startPath, { headers: { cookie } });
    expect(started.status).toBe(302);
    const code = new URL(started.location as string).hash.match(/code=([^&]+)/)?.[1];

    const exchange = await ask(worker, "/api/v1/app-sign-in/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier }),
    });
    expect(exchange.status).toBe(200);
    const headers = { "cf-access-token": JSON.parse(exchange.body).token };
    const info = await ask(worker, "/api/v1/info", { headers });
    expect(info.status).toBe(200);
    expect(JSON.parse(info.body).signedInAs).toBe(EMAIL);
  });

  test("a session never opens /admin", async () => {
    const { cookie, session } = await signIn(worker, "google");
    expect((await ask(worker, "/admin", { headers: { cookie } })).status).toBe(401);
    expect(
      (await ask(worker, "/admin", { headers: { "cf-access-jwt-assertion": session } })).status,
    ).toBe(401);
  });

  test.each([
    ["another audience", { aud: "someone-else" }, {}],
    ["another issuer", { iss: "https://evil.example" }, {}],
    ["an expired token", { exp: Math.floor(Date.now() / 1000) - 60 }, {}],
    ["another nonce", { nonce: "replayed" }, {}],
    ["an unknown signing key", { key: "stranger" }, {}],
    ["another state", {}, { state: "forged" }],
    ["a provider error", {}, { error: "access_denied" }],
  ] as const)("refuses %s", async (_name, claims, form) => {
    const flow = await start(worker, "apple", "/clubs");
    const token = await idToken("apple", {
      nonce: flow.nonce,
      ...claims,
      key: "key" in claims ? strangerKey : providerKey,
    });
    const res = await answer(
      worker,
      "apple",
      { state: flow.state, id_token: token, ...form },
      flow.cookie,
    );
    expect(res.status).toBe(303);
    expect(res.location).toStartWith("/signin?error=1&next=");
    expect(cookieValue(res.cookies, SESSION)).toBeUndefined();
  });

  test("refuses an answer this browser did not ask for", async () => {
    const flow = await start(worker, "apple");
    const form = { state: flow.state, id_token: await idToken("apple", { nonce: flow.nonce }) };
    const noCookie = await answer(worker, "apple", form);
    expect(cookieValue(noCookie.cookies, SESSION)).toBeUndefined();
    // A flow started for one provider does not finish at the other.
    const other = await answer(
      worker,
      "google",
      { ...form, id_token: await idToken("google", { nonce: flow.nonce }) },
      flow.cookie,
    );
    expect(cookieValue(other.cookies, SESSION)).toBeUndefined();
    // Providers answer diveten.com only.
    expect((await answer(worker, "apple", form, flow.cookie, OLD)).status).toBe(404);
  });

  test("refuses a session signed with another secret, or expired", async () => {
    const token = (secret: string, exp: number) =>
      new SignJWT({ email: EMAIL })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer(COM)
        .setAudience("diveten-session")
        .setSubject("apple:account-1")
        .setExpirationTime(exp)
        .sign(new TextEncoder().encode(secret));
    const now = Math.floor(Date.now() / 1000);
    const status = async (value: string) =>
      (await ask(worker, "/api/v1/info", { headers: { "cf-access-token": value } })).status;
    expect(await status(await token(SECRET, now + 60))).toBe(200);
    expect(await status(await token(`${SECRET}x`, now + 60))).toBe(401);
    expect(await status(await token(SECRET, now - 60))).toBe(401);
  });

  test.each([
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "/.//evil.example/",
    "/signin",
  ])("never returns to %s", async (next) => {
    expect((await signIn(worker, "google", next)).res.location).toBe("/meets");
  });

  test("sign-out clears the session, but not from another site", async () => {
    const out = await ask(worker, "/signout", { headers: { "sec-fetch-site": "same-origin" } });
    expect(out.location).toBe("/signin");
    expect(out.cookies.join()).toContain(`${SESSION}=; Path=/; Max-Age=0`);
    const cross = await ask(worker, "/signout", { headers: { "sec-fetch-site": "cross-site" } });
    expect(cross.cookies).toEqual([]);
  });

  test("the old host sends to diveten.com to sign in", async () => {
    const res = await ask(worker, "/meets", {}, OLD);
    expect(res.location).toBe("https://diveten.com/signin?next=%2Fmeets");
    const legacy = await ask(worker, `/api/v1/app-sign-in?state=${STATE}`, {}, OLD);
    expect(legacy.location).toStartWith("https://diveten.com/signin?next=");
  });

  test("the public pages name Apple and Google, not the emailed code", async () => {
    for (const path of ["/privacy", "/support"]) {
      const { body } = await ask(worker, path);
      expect(body).toContain("Apple or Google");
      expect(body).not.toContain("Cloudflare Access");
    }
  });
});

describe("own sign-in, switch off", () => {
  let worker: TestWorker;

  beforeAll(async () => {
    worker = await signInWorker({ accessIssuer: "http://127.0.0.1:1", accessAud: "site-aud" });
  });

  afterAll(async () => {
    await worker.dispose();
  });

  test("a provider can be tried, and its session opens nothing", async () => {
    const page = await ask(worker, "/signin?lang=en");
    expect(page.body).toContain('href="/signin/apple?next=%2Fsignin"');
    expect(page.body).toContain('href="/signin/google?next=%2Fsignin"');

    const { res, cookie, session } = await signIn(worker, "apple");
    expect(res.location).toBe("/signin");
    expect((await ask(worker, "/signin", { headers: { cookie } })).body).toContain(EMAIL);
    expect((await ask(worker, "/meets", { headers: { cookie } })).status).toBe(401);
    expect(
      (await ask(worker, "/api/v1/info", { headers: { "cf-access-token": session } })).status,
    ).toBe(401);
  });

  test("the public pages still describe Cloudflare Access", async () => {
    expect((await ask(worker, "/privacy")).body).toContain("Cloudflare Access");
  });
});

describe("own sign-in, bad configuration", () => {
  const workers: TestWorker[] = [];

  afterAll(async () => {
    for (const worker of workers) await worker.dispose();
  });

  test.each([
    ["an unknown mode", { signinMode: "bogus" }],
    ["no session secret", { signinMode: "own", sessionSecret: undefined }],
    ["a short session secret", { signinMode: "own", sessionSecret: "short" }],
  ])("fails closed with %s", async (_name, options) => {
    const worker = await signInWorker(options);
    workers.push(worker);
    for (const path of ["/meets", "/api/v1/info", "/signin"]) {
      expect((await ask(worker, path)).status).toBe(503);
    }
  });

  test("without client IDs: no /signin when off, 503 when on", async () => {
    const none = { appleClientId: undefined, googleClientId: undefined };
    const off = await signInWorker(none);
    const on = await signInWorker({ ...none, signinMode: "own" });
    workers.push(off, on);
    expect((await ask(off, "/signin")).status).toBe(404);
    expect((await ask(on, "/signin")).status).toBe(503);
  });
});
