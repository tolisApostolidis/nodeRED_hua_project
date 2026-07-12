import test from "node:test";
import assert from "node:assert/strict";

import {
  extractLocalizedText,
  normalizeObservation,
  normalizeStation
} from "../../src/js/normalization.mjs";

test("extractLocalizedText prefers English and falls back to the first text value", () => {
  assert.equal(
    extractLocalizedText([
      { text: "GRAN VIA CORTS CATALANES, 760", language: "ca" },
      { text: "GRAN VIA CORTS CATALANES, 760", language: "en" }
    ]),
    "GRAN VIA CORTS CATALANES, 760"
  );
  assert.equal(extractLocalizedText([{ text: "Fallback", language: "ca" }]), "Fallback");
  assert.equal(extractLocalizedText("Plain name"), "Plain name");
});

test("normalizeStation maps GBFS station_information into the internal Station template", () => {
  const station = normalizeStation({
    station_id: "1",
    name: [{ text: "GRAN VIA CORTS CATALANES, 760", language: "en" }],
    address: "GRAN VIA CORTS CATALANES, 760",
    lat: 41.3979779,
    lon: 2.1801069,
    capacity: 46,
    is_charging_station: true
  });

  assert.deepEqual(station, {
    id: "1",
    name: "GRAN VIA CORTS CATALANES, 760",
    address: "GRAN VIA CORTS CATALANES, 760",
    lat: 41.3979779,
    lon: 2.1801069,
    capacity: 46,
    isChargingStation: true
  });
});

test("normalizeObservation joins live status with station capacity and vehicle type counts", () => {
  const observation = normalizeObservation(
    {
      station_id: "1",
      num_vehicles_available: 9,
      num_vehicles_disabled: 4,
      num_docks_available: 29,
      num_docks_disabled: 1,
      last_reported: "2026-06-02T05:13:13.890Z",
      is_installed: true,
      is_renting: true,
      is_returning: true,
      vehicle_types_available: [
        { vehicle_type_id: "FIT", count: 0 },
        { vehicle_type_id: "BOOST", count: 1 },
        { vehicle_type_id: "ICONIC", count: 9 },
        { vehicle_type_id: "EFIT", count: 0 }
      ]
    },
    {
      id: "1",
      capacity: 46
    },
    "2026-06-02T05:13:47.000Z"
  );

  assert.equal(observation.stationId, "1");
  assert.equal(observation.bikesAvailable, 9);
  assert.equal(observation.ebikesAvailable, 1);
  assert.equal(observation.mechanicalAvailable, 9);
  assert.equal(observation.docksAvailable, 29);
  assert.equal(observation.capacity, 46);
  assert.equal(observation.denominatorPolicy, "station_capacity");
  assert.equal(observation.bikeAvailabilityRatio, 9 / 46);
  assert.equal(observation.dockAvailabilityRatio, 29 / 46);
  assert.equal(observation.isRenting, true);
  assert.equal(observation.isReturning, true);
});
