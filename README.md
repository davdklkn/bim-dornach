# Bim Dornach

Playful live departure board for the tram stop **Dornach** in Linz (near JKU). German UI. It lists Linz AG Straßenbahn departures **toward the city centre only** — Auwiesen, solarCity and short workings — and hides trams bound for JKU / Schumpeterstraße.

Static HTML, CSS and JS. No build step. GitHub Pages: [https://davdklkn.github.io/bim-dornach/](https://davdklkn.github.io/bim-dornach/).

## Run locally

```bash
python3 -m http.server 4173
```

Open `http://127.0.0.1:4173/`. A `file://` page cannot call the departure feed.

```bash
npm test
```

## Live data

| | |
| --- | --- |
| Stop | Linz/Donau, Dornach · EFA id `60500960` (the tram stop, not bus stop VH Dornach `60508079`) |
| Endpoint | `https://www.linzag.at/static/XML_DM_REQUEST` |
| Query | `type_dm=stopID`, `name_dm=60500960`, `mode=direct`, `useRealtime=1`, `outputFormat=JSON`, `stateless=1` |
| Filter | `servingLine.motType = 4` (Straßenbahn). Drop destinations matching Universität, JKU or Schumpeterstraße. |

Checked on 11 Dec 2026: the EFA server answers JSON and realtime delays, but it does **not** send `Access-Control-Allow-Origin` (only `Access-Control-Allow-Methods`). A browser on another origin cannot read the response. JSONP is not supported.

The page asks for departures in this order, every 30 seconds:

1. Same-origin `GET /api/departures` (Cloudflare Pages runs `_worker.js`, which fetches EFA server-side and caches for 25 seconds).
2. [`https://proxy.cors.dev/`](https://proxy.cors.dev/), a keyless GET proxy, which is what GitHub Pages uses. The target goes into `?url=`: checked on 24 Dec 2026, the path form (`proxy.cors.dev/https://…`) answers 400 in Chromium.
3. The Linz AG URL directly, if they add CORS later.

If all three fail, the last successful board stays in `localStorage` for up to 2 hours, with a clear “not live” line, or a retry error when there is nothing cached.

A GitHub Actions cron was not used. Actions can run at most every 5 minutes, and the proxy keeps the board truly live.

The map draws lines 1 and 2 from OpenStreetMap route relations (committed in `data/routes.json`, so Overpass is not called at runtime). Linz AG does not publish vehicle GPS. Marker positions are estimated from the realtime departure times at 13 stops spaced along both lines, labelled as estimated, with an arrow for the direction of travel. The next stop ahead of a tram decides where it is; between stops it runs at timetable speed. When a new estimate is slightly behind, the pin waits instead of reversing. Trips whose direction cannot be determined, cancelled trips and trips that have not left yet are not shown (a tram waiting at its first stop appears 2 minutes before departure). Pale pins have no realtime data. A failed or empty refresh keeps extrapolating the last known trams for up to 10 minutes. `GET /api/vehicles` bundles those monitors on Cloudflare; otherwise the page loads the same monitors via the proxy, then directly.

Times are Europe/Vienna wall-clock values from EFA. The countdown is computed in the browser from the realtime departure when the trip is monitored, otherwise from the planned time. Planned time, realtime (when it differs) and delay (`pünktlich`, `+N Min`, `N Min früher`, `ohne Echtzeit`) are all on the card.

## Play

Animated tram on the wires (click it, or the **Klingel** button — Web Audio bell, no autoplay). **Fang die Bim**: tap city trams for 20 seconds, leave the pale Uni tram alone. Cursor sparks. Themes **Tag / Nacht / Neon** (follows Vienna day/night until you choose). Type `bim`, or tap the Dornach sign five times.

Reduced motion turns off the decorative tram, snow and sparks. The game still runs after you start it.

## Deploy

`.github/workflows/pages.yml` deploys on every push to `main` with `actions/configure-pages`, `actions/upload-pages-artifact` and `actions/deploy-pages`.

`scripts/assemble.sh` stamps the version (`v` + workflow run number) into the page, top right, and into every script and style URL, so no browser mixes old and new files. An outdated tab turns the label into a reload button. Locally it reads `dev`.

Pages is set to **GitHub Actions** as the source. A push to `main` publishes https://davdklkn.github.io/bim-dornach/.

Cloudflare Pages (direct upload, no build) uses the same files as `_site` after the workflow’s assemble step. `_worker.js` at that root handles `/api/departures`; on GitHub Pages it is only a static file.
