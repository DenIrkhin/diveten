import { OLD_HOST } from "./api/v1.ts";

export function redirectOldHostPage(request: Request, url: URL): Response | null {
  if (url.hostname !== OLD_HOST || (request.method !== "GET" && request.method !== "HEAD")) {
    return null;
  }
  return new Response(null, {
    status: 308,
    headers: {
      location: `https://diveten.com${url.pathname}${url.search}`,
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}
