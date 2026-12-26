// Open mode: with `OPEN_ACCESS` "on", the web app and the read API also answer a request that
// carries no valid Access assertion, as a reader with no email, at most 300 a minute per address
// (`OPEN_LIMIT`, wrangler.jsonc). Off, every such request is refused, as before. /admin,
// /api/ingest* and the app sign-in routes never come through here. The switch alone opens nothing
// while Cloudflare Access stands in front of the site (docs/SETUP.md). The old host stays closed.

import { ADMIN_HEADERS, verifyAccessAssertion } from "./admin/auth.ts";
import { OLD_HOST } from "./api/v1.ts";
import type { Bindings } from "./index.ts";

export function isOpen(request: Request, env: Bindings): boolean {
  return env.OPEN_ACCESS === "on" && new URL(request.url).hostname !== OLD_HOST;
}

// Every reply is noindex, which a search engine sees only if it may fetch the page; crawlers that
// collect data get nothing.
export const ROBOTS_TXT = `User-agent: Amazonbot
User-agent: Applebot-Extended
User-agent: Bytespider
User-agent: CCBot
User-agent: ClaudeBot
User-agent: Google-Extended
User-agent: GPTBot
User-agent: meta-externalagent
User-agent: PerplexityBot
Disallow: /
`;

/**
 * Who is reading: the verified Access email, or in open mode nobody in particular. `limited`
 * counts a request with no assertion against its address.
 */
export async function verifyReader(
  request: Request,
  env: Bindings,
  limited = true,
): Promise<{ ok: true; email?: string } | { ok: false; response: Response }> {
  const auth = await verifyAccessAssertion(request, env);
  if (auth.ok || !isOpen(request, env)) return auth;
  if (!limited) return { ok: true };
  const key = request.headers.get("cf-connecting-ip") ?? "";
  if ((await env.OPEN_LIMIT.limit({ key })).success) return { ok: true };
  return {
    ok: false,
    response: Response.json(
      { error: "Too Many Requests" },
      { status: 429, headers: { ...ADMIN_HEADERS, "retry-after": "60" } },
    ),
  };
}
