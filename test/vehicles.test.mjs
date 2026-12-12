import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  headingOnRoute,
  locateVehicles,
  pointOnRoute,
  prepareRoutes,
  reconcileVehicles,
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

test("locate uses the soonest sighting of a trip", () => {
  const monitors = [
    {
      stopId: "60501010",
      trips: [{ id: "t1", line: "1", destination: "Auwiesen", countdown: 20, delayMin: 1 }],
    },
    {
      stopId: "60500960",
      trips: [{ id: "t1", line: "1", destination: "Auwiesen", countdown: 0, delayMin: 1 }],
    },
  ];
  const [vehicle] = locateVehicles(monitors, routes, 1_000);
  assert.equal(vehicle.destination, "Auwiesen");
  assert.ok(near([vehicle.lon, vehicle.lat], dornach, 180));
  assert.equal(vehicle.delayMin, 1);
});

test("a failed refresh keeps the trams already on the map", () => {
  const previous = [{ id: "t1", line: "1", atMin: 4, seenAt: 10, misses: 0 }];
  assert.deepEqual(reconcileVehicles(previous, [], false), previous);
  assert.deepEqual(reconcileVehicles(previous, [], true), previous);
});

test("a tram missing from two good refreshes is dropped, a new one is kept", () => {
  const previous = [{ id: "old", misses: 1 }];
  const incoming = [{ id: "new", atMin: 3 }];
  const next = reconcileVehicles(previous, incoming, true);
  assert.deepEqual(next.map((item) => item.id), ["new"]);
  const once = reconcileVehicles([{ id: "old", misses: 0 }], incoming, true);
  assert.deepEqual(once.map((item) => item.id), ["old", "new"]);
});

test("heading at Dornach points along the route", () => {
  const heading = headingOnRoute(citybound, dornach.min);
  assert.ok(Number.isFinite(heading));
  assert.ok(heading > -180 && heading <= 180);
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
