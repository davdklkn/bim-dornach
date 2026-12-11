/**
 * Cloudflare Pages advanced-mode worker (single file, no imports).
 *
 * GET /api/departures fetches the Linz AG EFA monitor for Dornach (60500960)
 * on the server, so the browser does not need CORS. Every other request is
 * the static site via env.ASSETS. On GitHub Pages this file is only a static
 * asset and is not executed.
 */
const EFA_URL =
  "https://www.linzag.at/static/XML_DM_REQUEST?locationServerActive=1&stateless=1&outputFormat=JSON&type_dm=stopID&name_dm=60500960&itdDateTimeDepArr=dep&limit=40&mode=direct&useRealtime=1";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "public, max-age=25",
  "access-control-allow-origin": "*",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/departures") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(JSON.stringify({ error: "method" }), {
          status: 405,
          headers: { ...JSON_HEADERS, allow: "GET, HEAD", "cache-control": "no-store" },
        });
      }
      try {
        const upstream = await fetch(EFA_URL, {
          cf: { cacheTtl: 25, cacheEverything: true },
          headers: { accept: "application/json" },
        });
        if (!upstream.ok) {
          return new Response(JSON.stringify({ error: "upstream", status: upstream.status }), {
            status: 502,
            headers: { ...JSON_HEADERS, "cache-control": "no-store" },
          });
        }
        const body = await upstream.text();
        return new Response(request.method === "HEAD" ? null : body, {
          status: 200,
          headers: JSON_HEADERS,
        });
      } catch {
        return new Response(JSON.stringify({ error: "fetch" }), {
          status: 502,
          headers: { ...JSON_HEADERS, "cache-control": "no-store" },
        });
      }
    }
    return env.ASSETS.fetch(request);
  },
};
