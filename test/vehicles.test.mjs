import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  SAMPLE_STOPS,
  advance,
  headingOnRoute,
  locateVehicles,
  minuteAt,
  minutesTo,
  nextStop,
  pointOnRoute,
  prepareRoutes,
  reconcileVehicles,
  shownMinute,
  tripsFromDepartureJson,
} from "../js/vehicles.js";

const routes = prepareRoutes(JSON.parse(readFileSync(new URL("../data/routes.json", import.meta.url), "utf8")).routes);
const citybound = routes.find((route) => route.line === "1" && route.direction === "Auwiesen");
const dornach = citybound.stops.find((stop) => stop.id === "60500960");

function near(point, stop, meters) {
  const dy = (point[1] - stop.lat) * 111320;
  const dx = (point[0] - stop.lon) * 111320 * Math.cos((stop.lat * Math.PI) / 180);
  return Math.hypot(dx, dy) < meters;
}

test("a tram due at Dornach now sits at Dornach", () => {
  const point = pointOnRoute(citybound, dornach.min);
  assert.ok(near(point, dornach, 180));
});

test("countdown walks the tram back toward the university", () => {
  const atStop = pointOnRoute(citybound, dornach.min);
  const earlier = pointOnRoute(citybound, dornach.min - dornach.min);
  assert.ok(near(earlier, citybound.stops[0], 250));
  assert.ok(!near(atStop, citybound.stops[0], 400));
});

const MIN = 60000;
const NOW = Date.parse("2026-12-11T12:00:00Z");
const sight = (stopId, destination, inMin, extra = {}) => ({
  stopId,
  ok: true,
  trips: [{ id: "t1", line: "1", destination, way: null, dueMs: NOW + inMin * MIN, delayMin: 0, ...extra }],
});
const locate = (monitors, now = NOW) => locateVehicles(monitors, routes, now);

test("locate uses the next stop ahead", () => {
  const [vehicle] = locate([sight("60501010", "Auwiesen", 20), sight("60500960", "Auwiesen", 0, { delayMin: 1 })]);
  assert.equal(vehicle.delayMin, 1);
  assert.ok(near(pointOnRoute(citybound, shownMinute(vehicle, NOW)), dornach, 180));
  // Still listed at Dornach long after leaving: the stop ahead decides.
  const [later] = locate([sight("60501010", "Auwiesen", 10), sight("60500960", "Auwiesen", -3)]);
  assert.equal(minuteAt(later, NOW), 8);
});

test("a refresh with the same departure time does not move the tram back", () => {
  const [before] = locate([sight("60501050", "Auwiesen", 5)]);
  const later = NOW + 50_000;
  const [after] = locate([sight("60501050", "Auwiesen", 5)], later);
  assert.equal(minuteAt(before, later), minuteAt(after, later));
});

test("a tram waits at its first stop until departure and stops at its destination", () => {
  const [waiting] = locate([sight("60500920", "Auwiesen", 2)]);
  assert.equal(shownMinute(waiting, NOW + MIN), 0);
  assert.equal(shownMinute(waiting, NOW + 3 * MIN), 1);
  assert.equal(locate([sight("60500920", "Auwiesen", 6)]).length, 0);
  const [short] = locate([sight("60501010", "Hauptbahnhof", 1)]);
  assert.equal(short.direction, "Auwiesen");
  assert.equal(shownMinute(short, NOW + 60 * MIN), 26);
});

test("a destination off the route never guesses the direction", () => {
  assert.equal(locate([sight("60500960", "Ferihumerstraße", 1)]).length, 0);
  // Two stops see it one after the other.
  const [ordered] = locate([sight("60500960", "Ferihumerstraße", 1), sight("60501050", "Ferihumerstraße", 10)]);
  assert.equal(ordered.direction, "Auwiesen");
  // Another trip shows what H means on this line.
  const [, flagged] = locate([
    sight("60501010", "Auwiesen", 1, { id: "t0", way: "H" }),
    sight("60500960", "Ferihumerstraße", 1, { way: "H" }),
  ]);
  assert.equal(flagged.direction, "Auwiesen");
});

test("a trip that starts down the line is not shown on the way there", () => {
  const other = { id: "t9", line: "1", destination: "Auwiesen", way: null, dueMs: NOW + 30 * MIN, delayMin: 0 };
  const upstream = { stopId: "60501050", ok: true, trips: [other] };
  const ids = (monitors) => locate(monitors).map((vehicle) => vehicle.id);
  assert.ok(!ids([sight("60501010", "Auwiesen", 12), upstream]).includes("t1"));
  // A stop that did not answer proves nothing.
  assert.ok(ids([sight("60501010", "Auwiesen", 12), { ...upstream, ok: false, trips: [] }]).includes("t1"));
});

test("a failed or empty refresh keeps the trams, but not forever", () => {
  const previous = locate([sight("60501050", "Auwiesen", 5)]);
  assert.deepEqual(reconcileVehicles(previous, [], false, NOW + MIN), previous);
  assert.deepEqual(reconcileVehicles(previous, [], true, NOW + MIN), previous);
  assert.deepEqual(reconcileVehicles(previous, [], false, NOW + 11 * MIN), []);
});

test("a tram missing twice is dropped, except on its last leg", () => {
  const all = SAMPLE_STOPS.map((stopId) => ({ stopId, ok: true, trips: [] }));
  const seen = (stopId, inMin) => locate([...all.filter((m) => m.stopId !== stopId), sight(stopId, "Auwiesen", inMin)]);
  const incoming = seen("60501010", 1).map((vehicle) => ({ ...vehicle, id: "new" }));
  const twice = (previous) => {
    const once = reconcileVehicles(previous, incoming, true, NOW + MIN);
    return reconcileVehicles(once, incoming, true, NOW + MIN).map((vehicle) => vehicle.id);
  };
  assert.deepEqual(twice(seen("60501050", 5)), ["new"]);
  assert.deepEqual(twice(seen("60501590", 0.5)), ["t1", "new"]);
});

test("the pin waits or catches up instead of reversing", () => {
  assert.equal(advance(null, 7, 0), 7);
  assert.equal(advance(5, 4.5, 1000), 5);
  assert.equal(advance(5, 9, 1000), 9);
  const step = advance(5, 6, 1000);
  assert.ok(step > 5 && step < 6);
});

test("next stop and minutes to Dornach", () => {
  const [vehicle] = locate([sight("60500960", "Auwiesen", 1.5)]);
  assert.equal(nextStop(citybound, vehicle, NOW).name, "Schumpeterstraße");
  assert.equal(minutesTo(citybound, vehicle, "60500960", NOW), 1.5);
  assert.equal(minutesTo(citybound, vehicle, "60500960", NOW + 2 * MIN), null);
});

test("monitored stops cover both lines without long gaps, same list in the worker", () => {
  for (const route of routes) {
    const mins = route.stops.filter((stop) => SAMPLE_STOPS.includes(stop.id)).map((stop) => stop.min);
    assert.equal(mins[0], 0);
    for (let i = 1; i < mins.length; i += 1) assert.ok(mins[i] - mins[i - 1] < 15, route.direction);
  }
  const worker = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");
  const list = worker.slice(worker.indexOf("const SAMPLE_STOPS"), worker.indexOf("];"));
  assert.deepEqual(list.match(/"\d+"/g).map((id) => id.slice(1, -1)), SAMPLE_STOPS);
});

test("cancelled trips are left out and realtime sets the due time", () => {
  const time = (minute) => ({ year: "2026", month: "12", day: "11", hour: "13", minute: String(minute) });
  const dep = (delay, extra = {}) => ({
    countdown: "9",
    dateTime: time(5),
    realDateTime: time(7),
    servingLine: { motType: "4", number: "1", direction: "Auwiesen", delay, realtime: "1", stateless: "esg:01001:E:H:f26", key: "5", ...extra },
  });
  const trips = tripsFromDepartureJson({ departureList: [dep("2"), dep("-9999")] }, NOW);
  assert.equal(trips.length, 1);
  assert.equal(trips[0].dueMs, NOW + 7 * MIN);
  assert.equal(trips[0].delayMin, 2);
  assert.equal(trips[0].way, "H");
});

test("heading at Dornach points along the route", () => {
  const heading = headingOnRoute(citybound, dornach.min);
  assert.ok(Number.isFinite(heading));
  assert.ok(heading > -180 && heading <= 180);
  assert.equal(headingOnRoute(citybound, 99), headingOnRoute(citybound, 45));
  assert.notEqual(headingOnRoute(citybound, 45), 0);
});

test("departure JSON keeps only tram lines 1 and 2", () => {
  const trips = tripsFromDepartureJson({
    departureList: [
      {
        countdown: "3",
        dateTime: { hour: "14", minute: "2" },
        attrs: [{ name: "AVMSTripID", value: "abc" }],
        servingLine: { motType: "4", number: "2", symbol: "2", direction: "solarCity", delay: "0", stateless: "esg:01002:E:H:f26", key: "1" },
      },
      {
        countdown: "4",
        servingLine: { motType: "5", number: "77", symbol: "77", direction: "Linz", delay: "0" },
      },
    ],
  });
  assert.equal(trips.length, 1);
  assert.equal(trips[0].id, "abc");
  assert.equal(trips[0].line, "2");
});
