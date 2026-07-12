import test from "node:test";
import assert from "node:assert/strict";

import { classifyStationEvents } from "../../src/js/eventRules.mjs";

const station = {
  id: "1",
  name: "GRAN VIA CORTS CATALANES, 760",
  lat: 41.3979779,
  lon: 2.1801069,
  capacity: 46
};

test("classifyStationEvents emits critical STATION_OFFLINE when a station cannot rent or return", () => {
  const events = classifyStationEvents({
    station,
    observation: {
      stationId: "1",
      observedAt: "2026-06-02T05:13:47.000Z",
      bikesAvailable: 9,
      docksAvailable: 29,
      bikeAvailabilityRatio: 9 / 46,
      dockAvailabilityRatio: 29 / 46,
      isRenting: false,
      isReturning: true,
      isInstalled: true
    },
    baselines: []
  });

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "STATION_OFFLINE");
  assert.equal(events[0].severity, "critical");
  assert.equal(events[0].station.id, "1");
});

test("classifyStationEvents uses baseline cutoffs for pickup shortage severity", () => {
  const events = classifyStationEvents({
    station,
    observation: {
      stationId: "1",
      observedAt: "2026-06-02T05:13:47.000Z",
      bikesAvailable: 2,
      docksAvailable: 40,
      bikeAvailabilityRatio: 2 / 46,
      dockAvailabilityRatio: 40 / 46,
      isRenting: true,
      isReturning: true,
      isInstalled: true
    },
    baselines: [
      {
        stationId: "1",
        dayType: "weekday",
        hour: 7,
        metric: "bike_availability_ratio",
        warningCutoff: 0.18,
        criticalCutoff: 0.08,
        method: "percentile",
        sampleCount: 180
      }
    ],
    now: "2026-06-02T05:13:47.000Z"
  });

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "PICKUP_SHORTAGE");
  assert.equal(events[0].severity, "critical");
  assert.equal(events[0].baseline.metric, "bike_availability_ratio");
});

test("classifyStationEvents selects hourly baselines in Europe/Madrid local time", () => {
  const events = classifyStationEvents({
    station,
    observation: {
      stationId: "1",
      observedAt: "2026-06-01T22:30:00.000Z",
      bikesAvailable: 2,
      docksAvailable: 40,
      bikeAvailabilityRatio: 2 / 46,
      dockAvailabilityRatio: 40 / 46,
      isRenting: true,
      isReturning: true,
      isInstalled: true
    },
    baselines: [
      {
        stationId: "1",
        dayType: "weekday",
        hour: 22,
        metric: "bike_availability_ratio",
        warningCutoff: 0.01,
        criticalCutoff: 0.005,
        method: "utc-control",
        sampleCount: 10
      },
      {
        stationId: "1",
        dayType: "weekday",
        hour: 0,
        metric: "bike_availability_ratio",
        warningCutoff: 0.18,
        criticalCutoff: 0.08,
        method: "madrid-local",
        sampleCount: 180
      }
    ]
  });

  assert.equal(events.length, 1);
  assert.equal(events[0].baseline.hour, 0);
  assert.equal(events[0].baseline.method, "madrid-local");
  assert.equal(events[0].baseline.fallbackLevel, "exact");
});

test("classifyStationEvents reports hierarchical fallback level for sparse station baselines", () => {
  const events = classifyStationEvents({
    station,
    observation: {
      stationId: "1",
      observedAt: "2026-06-02T05:13:47.000Z",
      bikesAvailable: 2,
      docksAvailable: 40,
      bikeAvailabilityRatio: 2 / 46,
      dockAvailabilityRatio: 40 / 46,
      isRenting: true,
      isReturning: true,
      isInstalled: true
    },
    baselines: [
      {
        stationId: "1",
        dayType: "weekday",
        hour: 8,
        metric: "bike_availability_ratio",
        warningCutoff: 0.17,
        criticalCutoff: 0.07,
        method: "percentile",
        sampleCount: 80
      },
      {
        stationId: "1",
        dayType: "weekday",
        hour: 9,
        metric: "bike_availability_ratio",
        warningCutoff: 0.19,
        criticalCutoff: 0.09,
        method: "percentile",
        sampleCount: 100
      },
      {
        stationId: "__global__",
        dayType: "weekday",
        hour: 7,
        metric: "bike_availability_ratio",
        warningCutoff: 0.2,
        criticalCutoff: 0.1,
        method: "global-percentile",
        sampleCount: 300
      }
    ]
  });

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "PICKUP_SHORTAGE");
  assert.equal(events[0].baseline.fallbackLevel, "station_daytype_all_hours");
  assert.equal(events[0].baseline.sampleCount, 180);
  assert.equal(events[0].baseline.warningCutoff.toFixed(3), "0.181");
});

test("classifyStationEvents emits return shortage when docks are below baseline", () => {
  const events = classifyStationEvents({
    station,
    observation: {
      stationId: "1",
      observedAt: "2026-06-02T05:13:47.000Z",
      bikesAvailable: 42,
      docksAvailable: 2,
      bikeAvailabilityRatio: 42 / 46,
      dockAvailabilityRatio: 2 / 46,
      isRenting: true,
      isReturning: true,
      isInstalled: true
    },
    baselines: [
      {
        stationId: "1",
        dayType: "weekday",
        hour: 7,
        metric: "dock_availability_ratio",
        warningCutoff: 0.2,
        criticalCutoff: 0.06,
        method: "kmeans",
        sampleCount: 220
      }
    ],
    now: "2026-06-02T05:13:47.000Z"
  });

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "RETURN_SHORTAGE");
  assert.equal(events[0].severity, "critical");
});

test("classifyStationEvents falls back to static cutoffs when no baseline exists", () => {
  const events = classifyStationEvents({
    station,
    observation: {
      stationId: "1",
      observedAt: "2026-06-02T05:13:47.000Z",
      bikesAvailable: 6,
      docksAvailable: 40,
      bikeAvailabilityRatio: 6 / 46,
      dockAvailabilityRatio: 40 / 46,
      isRenting: true,
      isReturning: true,
      isInstalled: true
    },
    baselines: []
  });

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "PICKUP_SHORTAGE");
  assert.equal(events[0].severity, "warning");
  assert.equal(events[0].baseline.method, "static-default");
  assert.equal(events[0].baseline.sampleCount, 0);
  assert.equal(events[0].baseline.fallbackLevel, "static_default");
});

test("classifyStationEvents gives offline status priority over availability shortages", () => {
  const events = classifyStationEvents({
    station,
    observation: {
      stationId: "1",
      observedAt: "2026-06-02T05:13:47.000Z",
      bikesAvailable: 0,
      docksAvailable: 0,
      bikeAvailabilityRatio: 0,
      dockAvailabilityRatio: 0,
      isRenting: false,
      isReturning: false,
      isInstalled: true
    },
    baselines: []
  });

  assert.deepEqual(events.map((event) => event.type), ["STATION_OFFLINE"]);
});
