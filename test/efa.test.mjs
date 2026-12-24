import assert from "node:assert/strict";
import test from "node:test";
import {
  blindText,
  buildEfaUrl,
  countdown,
  delayInfo,
  isCityboundTram,
  parseDepartures,
  proxyUrl,
  viennaWallTimeToDate,
} from "../js/efa.js";

const wall = (hour, minute, extra = {}) => ({
  year: "2026",
  month: "12",
  day: "11",
  hour: String(hour),
  minute: String(minute),
  ...extra,
});

function trip({ line = "1", dest = "Auwiesen", mot = "4", name = "Straßenbahn", planned, real, realtime = "1", status = "MONITORED" }) {
  return {
    countdown: "3",
    dateTime: planned,
    realDateTime: real,
    realtimeTripStatus: status,
    servingLine: {
      number: line,
      symbol: line,
      name,
      motType: mot,
      direction: dest,
      realtime,
      stateless: "esg:01001:E:H:f26",
    },
  };
}

test("winter wall time in Vienna is CET (UTC+1)", () => {
  const date = viennaWallTimeToDate(wall(13, 29));
  assert.equal(date.toISOString(), "2026-12-11T12:29:00.000Z");
});

test("summer wall time in Vienna is CEST (UTC+2)", () => {
  const date = viennaWallTimeToDate({
    year: "2026",
    month: "7",
    day: "15",
    hour: "13",
    minute: "0",
  });
  assert.equal(date.toISOString(), "2026-07-15T11:00:00.000Z");
});

test("keeps citybound trams and drops the university direction and buses", () => {
  assert.equal(isCityboundTram(trip({ dest: "Auwiesen" })), true);
  assert.equal(isCityboundTram(trip({ line: "2", dest: "solarCity" })), true);
  assert.equal(isCityboundTram(trip({ dest: "Ferihumerstraße" })), true);
  assert.equal(isCityboundTram(trip({ line: "N82", dest: "solarCity" })), true);
  assert.equal(isCityboundTram(trip({ dest: "Universität" })), false);
  assert.equal(isCityboundTram(trip({ dest: "JKU Universität" })), false);
  assert.equal(isCityboundTram(trip({ dest: "Schumpeterstraße" })), false);
  assert.equal(
    isCityboundTram(trip({ dest: "Auwiesen", mot: "5", name: "Bus" })),
    false,
  );
});

test("parses planned time, realtime delay, and sorts citybound trips only", () => {
  const json = {
    dm: { points: { point: { name: "Linz/Donau, Dornach" } } },
    departureList: [
      trip({
        line: "1",
        dest: "Universität",
        planned: wall(13, 26),
        real: wall(13, 26),
      }),
      trip({
        line: "2",
        dest: "solarCity",
        planned: wall(13, 32),
        real: wall(13, 33),
      }),
      trip({
        line: "1",
        dest: "Auwiesen",
        planned: wall(13, 29),
        real: wall(13, 29),
      }),
      trip({
        line: "77",
        dest: "Hauptplatz",
        mot: "5",
        name: "Bus",
        planned: wall(13, 28),
        real: wall(13, 28),
      }),
    ],
  };

  const trips = parseDepartures(json);
  assert.deepEqual(
    trips.map((item) => item.destination),
    ["Auwiesen", "solarCity"],
  );
  assert.equal(trips[0].plannedLabel, "13:29");
  assert.equal(trips[0].delayMin, 0);
  assert.equal(delayInfo(trips[0]).text, "pünktlich");
  assert.equal(trips[1].delayMin, 1);
  assert.equal(delayInfo(trips[1]).text, "+1 Min");
  assert.equal(trips[1].realtimeLabel, "13:33");
});

test("delay across midnight and an early tram", () => {
  const json = {
    dm: {},
    departureList: [
      trip({
        dest: "Auwiesen",
        planned: wall(23, 58),
        real: { ...wall(0, 3), day: "12" },
      }),
      trip({
        line: "2",
        dest: "solarCity",
        planned: wall(14, 10),
        real: wall(14, 8),
      }),
    ],
  };
  const trips = parseDepartures(json);
  assert.equal(trips[0].delayMin, -2);
  assert.equal(delayInfo(trips[0]).text, "2 Min früher");
  assert.equal(trips[1].delayMin, 5);
});

test("unmonitored trips stay on the timetable", () => {
  const json = {
    dm: {},
    departureList: [
      trip({
        dest: "Auwiesen",
        planned: wall(18, 4),
        real: null,
        realtime: "0",
        status: "PLANNED",
      }),
    ],
  };
  const [only] = parseDepartures(json);
  assert.equal(only.monitored, false);
  assert.equal(only.delayMin, null);
  assert.equal(delayInfo(only).text, "ohne Echtzeit");
  assert.equal(only.whenMs, viennaWallTimeToDate(wall(18, 4)).getTime());
});

test("countdown buckets", () => {
  const when = Date.parse("2026-12-11T12:29:00.000Z");
  assert.equal(countdown(when, when - 10_000).text, "jetzt");
  assert.equal(countdown(when, when - 45_000).text, "1 Min");
  assert.equal(countdown(when, when - 4 * 60_000 - 5_000).minutes, 5);
  assert.equal(countdown(when, when + 30_000), null);
});

test("request url pins Dornach and realtime departures", () => {
  const url = new URL(buildEfaUrl());
  assert.equal(url.hostname, "www.linzag.at");
  assert.equal(url.pathname, "/static/XML_DM_REQUEST");
  assert.equal(url.searchParams.get("name_dm"), "60500960");
  assert.equal(url.searchParams.get("type_dm"), "stopID");
  assert.equal(url.searchParams.get("useRealtime"), "1");
  assert.equal(url.searchParams.get("mode"), "direct");
  assert.equal(url.searchParams.get("outputFormat"), "JSON");
});

test("destination blind stays short", () => {
  assert.equal(blindText("solarCity"), "SOLARCITY");
  assert.equal(blindText("Auwiesen"), "AUWIESEN");
  assert.equal(blindText("Remise Kleinmünchen"), "REMISE");
});

test("a single departure object is accepted", () => {
  const json = {
    dm: {},
    departureList: trip({
      dest: "Auwiesen",
      planned: wall(9, 1),
      real: wall(9, 1),
    }),
  };
  assert.equal(parseDepartures(json).length, 1);
});

test("rejects a proxy error payload", () => {
  assert.throws(() => parseDepartures({ error: "nope" }), /unbekanntes Format/);
});

test("cancelled trams are not on the board", () => {
  const gone = trip({ dest: "Auwiesen", planned: wall(9, 1), real: wall(9, 1) });
  gone.servingLine.delay = "-9999";
  assert.equal(parseDepartures({ dm: {}, departureList: [gone] }).length, 0);
});

test("the proxy gets the whole target in its url parameter", () => {
  const url = new URL(proxyUrl(buildEfaUrl()));
  assert.equal(url.origin, "https://proxy.cors.dev");
  assert.deepEqual([...url.searchParams], [["url", buildEfaUrl()]]);
});
