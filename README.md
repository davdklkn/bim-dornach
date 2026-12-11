# Bim Dornach

Playful live departure board for the tram stop **Dornach** in Linz (near JKU). German UI. It lists Linz AG Straßenbahn departures **toward the city centre only** — Auwiesen, solarCity and short workings — and hides trams bound for JKU / Schumpeterstraße.

Static HTML, CSS and JS. No build step. GitHub Pages: [https://davdklkn.github.io/bim-dornach/](https://davdklkn.github.io/bim-dornach/).

## Run locally

```bash
python3 -m http.server 4173
```

Open `http://127.0.0.1:4173/`. A `file://` page cannot call the departure feed.

```bash
node --test test/efa.test.mjs
```

## Live data

| | |
| --- | --- |
| Stop | Linz/Donau, Dornach · EFA id `60500960` (the tram stop, not bus stop VH Dornach `60508079`) |
| Endpoint | `https://www.linzag.at/static/XML_DM_REQUEST` |
| Query | `type_dm=stopID`, `name_dm=60500960`, `mode=direct`, `useRealtime=1`, `outputFormat=JSON`, `stateless=1` |
| Filter | `servingLine.motType = 4` (Straßenbahn). Drop destinations matching Universität, JKU or Schumpeterstraße. |

Checked on 11 Dec 2026: the EFA server answers JSON and realtime delays, but it does **not** send `Access-Control-Allow-Origin` (only `Access-Control-Allow-Methods`). A browser on another origin cannot read the response. JSONP is not supported.

The page therefore calls Linz AG through [`https://proxy.cors.dev/`](https://proxy.cors.dev/), a keyless GET proxy that reflects the page `Origin`, needs no account, and is free. Refresh is every 30 seconds. If the proxy fails, the page tries the Linz AG URL directly (useful if they add CORS later). If both fail, it shows the last successful board from `localStorage` (up to 2 hours) with a clear “not live” line, or an error and a retry button when there is nothing cached.

A GitHub Actions cron was not used. Actions can run at most every 5 minutes, and the proxy keeps the board truly live.

Times are Europe/Vienna wall-clock values from EFA. The countdown is computed in the browser from the realtime departure when the trip is monitored, otherwise from the planned time. Planned time, realtime (when it differs) and delay (`pünktlich`, `+N Min`, `N Min früher`, `ohne Echtzeit`) are all on the card.

## Play

Animated tram on the wires (click it, or the **Klingel** button — Web Audio bell, no autoplay). **Fang die Bim**: tap city trams for 20 seconds, leave the pale Uni tram alone. Cursor sparks. Themes **Tag / Nacht / Neon** (follows Vienna day/night until you choose). Type `bim`, or tap the Dornach sign five times.

Reduced motion turns off the decorative tram, snow and sparks. The game still runs after you start it.

## Deploy

`.github/workflows/pages.yml` deploys on every push to `main` with `actions/configure-pages`, `actions/upload-pages-artifact` and `actions/deploy-pages`.

The repo owner may still need to merge the pull request and, once, set **Settings → Pages → Build and deployment → Source: GitHub Actions**.
