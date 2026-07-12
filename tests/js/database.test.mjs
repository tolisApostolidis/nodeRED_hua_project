import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  BicingDatabase,
  initializeSchema
} from "../../src/js/database.mjs";

test("BicingDatabase stores stations, observations, events, and subscriptions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bicing-db-"));
  const dbPath = join(dir, "bicing.sqlite");
  try {
    initializeSchema(dbPath);
    const db = new BicingDatabase(dbPath);
    db.upsertStations([
      {
        id: "1",
        name: "Gran Via",
        address: "Gran Via",
        lat: 41.39,
        lon: 2.18,
        capacity: 46,
        isChargingStation: true
      }
    ]);
    db.insertObservations([
      {
        stationId: "1",
        observedAt: "2026-06-02T05:13:47.000Z",
        bikesAvailable: 2,
        mechanicalAvailable: 1,
        ebikesAvailable: 1,
        docksAvailable: 40,
        disabledVehicles: 0,
        disabledDocks: 0,
        isInstalled: true,
        isRenting: true,
        isReturning: true,
        bikeAvailabilityRatio: 2 / 46,
        dockAvailabilityRatio: 40 / 46
      }
    ]);
    const subscription = db.createSubscription({
      userLabel: "demo-user",
      stationId: "1",
      direction: "pickup",
      minSeverity: "warning",
      thresholdProfile: "baseline",
      cooldownSeconds: 600
    });
    db.insertEvent({
      id: "event-1",
      station: { id: "1" },
      type: "PICKUP_SHORTAGE",
      severity: "warning",
      observedAt: "2026-06-02T05:13:47.000Z",
      payload: { hello: "world" }
    });

    assert.equal(db.getStations().length, 1);
    assert.equal(db.getRecentEvents({ stationId: "1" }).length, 1);
    assert.equal(db.getSubscriptions()[0].id, subscription.id);
    assert.equal(db.getLastNotification({ subscriptionId: subscription.id, stationId: "1", eventType: "PICKUP_SHORTAGE" }), null);
    assert.throws(
      () =>
        db.createSubscription({
          userLabel: "bad-user",
          stationId: "1",
          direction: "depart",
          minSeverity: "warning",
          cooldownSeconds: 600
        }),
      /direction must be pickup, return, or both/
    );
    db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
