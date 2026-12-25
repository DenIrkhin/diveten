// DiveTen's own sign-in: /signin, /signin/{apple,google} and their callbacks, /signout.
//
// OpenID Connect with `response_mode=form_post`: the provider posts an ID token to the callback,
// and the Worker checks its signature, issuer, audience, expiry and nonce. No client secret and no
// call to a token endpoint; the only outgoing request reads the provider's public keys. `state` and
// `nonce` live in a signed ten-minute cookie, `SameSite=None` because the answer is a cross-site
// POST. A provider is offered once its client ID and SESSION_SECRET are set, in either mode, so it
// can be tried while Access still guards the site.

import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify, SignJWT } from "jose";
import { fromOtherSite } from "../admin/auth.ts";
import { OLD_HOST } from "../api/v1.ts";
import { type Lang, resolveLang } from "../i18n.ts";
import type { Bindings } from "../index.ts";
import { redirectOldHostPage } from "../old-host-redirect.ts";
import {
  mintSession,
  readCookie,
  SESSION_COOKIE,
  SESSION_TTL_S,
  SITE,
  sessionKey,
  signInMode,
  signInUnconfigured,
  verifySession,
} from "./session.ts";

const FLOW_COOKIE = "__Host-diveten-signin";
const FLOW_AUDIENCE = "diveten-signin-flow";
const FLOW_TTL_S = 600;
const MAX_CALLBACK_BODY = 16 * 1024;

interface Provider {
  authorize: string;
  issuers: string[];
  keys: JWTVerifyGetKey;
  params: Record<string, string>;
  clientId: (env: Bindings) => string | undefined;
}

type ProviderName = "apple" | "google";

const PROVIDERS: Record<ProviderName, Provider> = {
  apple: {
    authorize: "https://appleid.apple.com/auth/authorize",
    issuers: ["https://appleid.apple.com"],
    keys: createRemoteJWKSet(new URL("https://appleid.apple.com/auth/keys")),
    params: { response_type: "code id_token", scope: "email" },
    clientId: (env) => env.APPLE_CLIENT_ID,
  },
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    keys: createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs")),
    params: { response_type: "id_token", scope: "openid email", prompt: "select_account" },
    clientId: (env) => env.GOOGLE_CLIENT_ID,
  },
};

const PROVIDER_PATH = /^\/signin\/(apple|google)(\/callback)?$/;

export function isSignInPath(pathname: string): boolean {
  return pathname === "/signin" || pathname.startsWith("/signin/") || pathname === "/signout";
}

/** A path of this site to return to after sign-in; `fallback` for anything else. */
function safeNext(raw: string | null | undefined, fallback: string): string {
  if (!raw || raw.length > 1024 || !raw.startsWith("/")) return fallback;
  const url = new URL(raw, SITE);
  // `//host` would leave the site, also when dot segments only produce it here.
  if (url.origin !== SITE || url.pathname.startsWith("//") || isSignInPath(url.pathname)) {
    return fallback;
  }
  return `${url.pathname}${url.search}`;
}

function sessionCookie(value: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function flowCookie(value: string, maxAge: number): string {
  return `${FLOW_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None`;
}

function redirect(status: 302 | 303, location: string, cookies: string[] = []): Response {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
    "referrer-policy": "no-referrer",
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status, headers });
}

function plain(status: number, error: string, extra: Record<string, string> = {}): Response {
  return Response.json(
    { error },
    { status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex", ...extra } },
  );
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function startSignIn(
  name: ProviderName,
  clientId: string,
  key: Uint8Array,
  next: string,
): Promise<Response> {
  const provider = PROVIDERS[name];
  const state = randomToken();
  const nonce = randomToken();
  const flow = await new SignJWT({ provider: name, state, nonce, next })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(FLOW_AUDIENCE)
    .setExpirationTime(Math.floor(Date.now() / 1000) + FLOW_TTL_S)
    .sign(key);
  const target = new URL(provider.authorize);
  target.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${SITE}/signin/${name}/callback`,
    response_mode: "form_post",
    state,
    nonce,
    ...provider.params,
  }).toString();
  return redirect(302, target.href, [flowCookie(flow, FLOW_TTL_S)]);
}

/**
 * The provider's cross-site POST. Every refusal returns to /signin with no session; the log names
 * the reason, never a value.
 */
async function finishSignIn(
  request: Request,
  name: ProviderName,
  clientId: string,
  key: Uint8Array,
  fallback: string,
): Promise<Response> {
  let next = fallback;
  const refuse = (reason: string) => {
    console.log(`sign-in with ${name} refused: ${reason}`);
    return redirect(303, `/signin?error=1&next=${encodeURIComponent(next)}`, [flowCookie("", 0)]);
  };

  const mediaType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/x-www-form-urlencoded") return refuse("content type");
  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_CALLBACK_BODY) return refuse("body size");
  const form = new URLSearchParams(new TextDecoder().decode(raw));

  let flow: Record<string, unknown>;
  try {
    ({ payload: flow } = await jwtVerify(readCookie(request, FLOW_COOKIE) ?? "", key, {
      audience: FLOW_AUDIENCE,
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    }));
  } catch {
    return refuse("no sign-in in progress");
  }
  if (flow.provider !== name || form.get("state") !== flow.state) return refuse("state");
  next = safeNext(String(flow.next), fallback);

  const idToken = form.get("id_token");
  if (form.has("error") || !idToken) return refuse("provider error");

  const provider = PROVIDERS[name];
  let subject: string;
  let email: string | undefined;
  try {
    const { payload } = await jwtVerify(idToken, provider.keys, {
      issuer: provider.issuers,
      audience: clientId,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "sub", "nonce"],
    });
    if (payload.nonce !== flow.nonce) return refuse("nonce");
    subject = `${name}:${payload.sub}`;
    email = typeof payload.email === "string" ? payload.email : undefined;
  } catch (error) {
    return refuse(`ID token ${error instanceof errors.JOSEError ? error.code : "unreadable"}`);
  }

  const session = await mintSession(key, subject, email);
  return redirect(303, next, [sessionCookie(session, SESSION_TTL_S), flowCookie("", 0)]);
}

const TEXT: Record<
  Lang,
  {
    title: string;
    intro: string;
    apple: string;
    google: string;
    failed: string;
    signedIn: string;
    signedInAs: string;
    open: string;
    signOut: string;
    privacy: string;
    support: string;
    other: string;
  }
> = {
  fr: {
    title: "Connexion",
    intro: "Connectez-vous pour voir les résultats des compétitions de plongeon.",
    apple: "Se connecter avec Apple",
    google: "Se connecter avec Google",
    failed: "La connexion n'a pas abouti. Réessayez.",
    signedIn: "Vous êtes connecté.",
    signedInAs: "Connecté\u00A0:",
    open: "Ouvrir DiveTen",
    signOut: "Se déconnecter",
    privacy: "Confidentialité",
    support: "Aide",
    other: "English",
  },
  en: {
    title: "Sign in",
    intro: "Sign in to see diving meet results.",
    apple: "Sign in with Apple",
    google: "Sign in with Google",
    failed: "Sign-in did not finish. Try again.",
    signedIn: "You are signed in.",
    signedInAs: "Signed in as",
    open: "Open DiveTen",
    signOut: "Sign out",
    privacy: "Privacy",
    support: "Support",
    other: "Français",
  },
};

const STYLE = `
:root{color-scheme:light dark;--bg:#ffffff;--border:#e2e8f0;--text:#0f172a;--muted:#5b6b82;--link:#0369a1;--focus:#0284c7}
@media (prefers-color-scheme:dark){:root{--bg:#0f172a;--border:#334155;--text:#f1f5f9;--muted:#94a3b8;--link:#38bdf8;--focus:#67e8f9}}
*{box-sizing:border-box}
body{margin:0;padding:24px 16px;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.5}
main{max-width:22rem;margin:0 auto;text-align:center}
h1{font-size:1.45rem;margin:16px 0 8px}
a{color:var(--link)}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.button{display:flex;align-items:center;justify-content:center;gap:10px;min-height:48px;margin:12px 0;padding:8px 16px;border:1px solid var(--border);border-radius:10px;font-weight:600;text-decoration:none;overflow-wrap:anywhere}
.apple{background:#000000;border-color:#000000;color:#ffffff}
@media (prefers-color-scheme:dark){.apple{background:#ffffff;border-color:#ffffff;color:#000000}}
.google{background:#ffffff;border-color:#747775;color:#1f1f1f}
.open{background:#0c4a6e;border-color:#0c4a6e;color:#ffffff}
.error{font-weight:600}
.meta{color:var(--muted);font-size:.9rem;margin-top:24px;overflow-wrap:anywhere}
`;

const MARK =
  '<svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true" focusable="false"><rect width="64" height="64" rx="14" fill="#0c4a6e"/><text x="32" y="33" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-family="Arial, Helvetica, sans-serif" font-size="38" font-weight="700" letter-spacing="-1">10</text></svg>';

const LOGOS: Record<ProviderName, string> = {
  apple:
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M16.37 12.75c.03 3.02 2.65 4.03 2.68 4.04-.02.07-.42 1.44-1.38 2.85-.83 1.21-1.7 2.42-3.06 2.45-1.34.02-1.77-.8-3.3-.8-1.53 0-2.01.77-3.28.82-1.31.05-2.32-1.31-3.16-2.52-1.72-2.48-3.03-7.01-1.27-10.07a4.9 4.9 0 0 1 4.14-2.51c1.29-.02 2.51.87 3.3.87.79 0 2.27-1.07 3.83-.92.65.03 2.48.26 3.66 1.98-.09.06-2.18 1.28-2.16 3.81M13.85 5.34c.7-.85 1.17-2.03 1.04-3.2-1.01.04-2.23.67-2.95 1.52-.65.75-1.22 1.95-1.06 3.1 1.12.09 2.27-.57 2.97-1.42"/></svg>',
  google:
    '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true" focusable="false"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
};

function escapeAttribute(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function signInPage(
  request: Request,
  key: Uint8Array,
  offered: ProviderName[],
  next: string,
): Promise<Response> {
  const { lang, setCookie } = resolveLang(request);
  const t = TEXT[lang];
  const url = new URL(request.url);
  const nextParam = `next=${encodeURIComponent(next)}`;
  const token = readCookie(request, SESSION_COOKIE);
  const session = token ? await verifySession(key, token) : null;

  const body = session
    ? `<p>${session.email ? `${t.signedInAs} ${escapeAttribute(session.email)}` : t.signedIn}</p>
<a class="button open" href="${escapeAttribute(next === "/signin" ? "/" : next)}">${t.open}</a>
<p><a href="/signout">${t.signOut}</a></p>`
    : `${url.searchParams.has("error") ? `<p class="error" role="alert">${t.failed}</p>` : ""}<p>${t.intro}</p>
${offered
  .map(
    (name) =>
      `<a class="button ${name}" href="/signin/${name}?${escapeAttribute(nextParam)}">${LOGOS[name]}<span>${t[name]}</span></a>`,
  )
  .join("\n")}`;

  const otherLang = lang === "fr" ? "en" : "fr";
  const anchor = lang === "fr" ? "" : "#en";
  const html = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.title} · DiveTen</title>
<link rel="icon" href="data:,">
<style>${STYLE}</style>
</head>
<body>
<main>
${MARK}
<h1>DiveTen</h1>
${body}
<p class="meta"><a href="/privacy${anchor}">${t.privacy}</a> · <a href="/support${anchor}">${t.support}</a> · <a href="/signin?lang=${otherLang}&amp;${escapeAttribute(nextParam)}" lang="${otherLang}">${t.other}</a></p>
</main>
</body>
</html>
`;
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-language": lang,
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  if (setCookie) headers.append("set-cookie", setCookie);
  return new Response(request.method === "HEAD" ? null : html, { status: 200, headers });
}

export async function handleSignIn(request: Request, env: Bindings): Promise<Response> {
  const url = new URL(request.url);
  const mode = signInMode(env);
  if (mode === null) return signInUnconfigured();
  const key = sessionKey(env);
  const offered = (Object.keys(PROVIDERS) as ProviderName[]).filter((name) =>
    PROVIDERS[name].clientId(env),
  );
  if (!key || offered.length === 0) {
    return mode === "own" ? signInUnconfigured() : plain(404, "Not Found");
  }

  const match = url.pathname.match(PROVIDER_PATH);
  const name = match?.[1] as ProviderName | undefined;
  const isCallback = match?.[2] !== undefined;
  if (url.pathname !== "/signin" && url.pathname !== "/signout") {
    if (!name || !offered.includes(name)) return plain(404, "Not Found");
  }

  // Providers answer diveten.com only.
  if (isCallback && url.hostname === OLD_HOST) return plain(404, "Not Found");
  const oldHost = redirectOldHostPage(request, url);
  if (oldHost) return oldHost;

  const allowed = isCallback ? ["POST"] : ["GET", "HEAD"];
  if (!allowed.includes(request.method)) {
    return plain(405, "Method Not Allowed", { allow: allowed.join(", ") });
  }

  // While Access still guards the site, sign-in ends on /signin, which shows who is signed in.
  const fallback = mode === "own" ? "/meets" : "/signin";

  if (url.pathname === "/signout") {
    // Another site cannot sign a reader out.
    return redirect(303, "/signin", fromOtherSite(request) ? [] : [sessionCookie("", 0)]);
  }

  const next = safeNext(url.searchParams.get("next"), fallback);
  if (!name) return signInPage(request, key, offered, next);
  const clientId = PROVIDERS[name].clientId(env) as string;
  return isCallback
    ? finishSignIn(request, name, clientId, key, fallback)
    : startSignIn(name, clientId, key, next);
}
