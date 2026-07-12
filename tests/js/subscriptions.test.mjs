import test from "node:test";
import assert from "node:assert/strict";

import {
  buildMqttTopic,
  matchSubscriptions,
  shouldNotify,
  validateSubscriptionInput
} from "../../src/js/subscriptions.mjs";

test("buildMqttTopic creates stable station and event scoped topics", () => {
  assert.equal(
    buildMqttTopic({ stationId: "1", eventType: "PICKUP_SHORTAGE" }),
    "bicing/alerts/1/PICKUP_SHORTAGE"
  );
});

test("matchSubscriptions respects station, direction, and minimum severity", () => {
  const event = {
    station: { id: "1" },
    type: "PICKUP_SHORTAGE",
    severity: "warning"
  };
  const subscriptions = [
    { id: 1, stationId: "1", direction: "pickup", minSeverity: "info" },
    { id: 2, stationId: "1", direction: "return", minSeverity: "info" },
    { id: 3, stationId: "2", direction: "pickup", minSeverity: "info" },
    { id: 4, stationId: "1", direction: "pickup", minSeverity: "critical" }
  ];

  assert.deepEqual(
    matchSubscriptions({ event, subscriptions }).map((subscription) => subscription.id),
    [1]
  );
});

test("shouldNotify enforces cooldown windows per subscription and event type", () => {
  const subscription = {
    id: 7,
    stationId: "1",
    direction: "pickup",
    cooldownSeconds: 600
  };
  const event = {
    station: { id: "1" },
    type: "PICKUP_SHORTAGE",
    observedAt: "2026-06-02T05:10:00.000Z"
  };
  const recentNotification = {
    subscriptionId: 7,
    stationId: "1",
    eventType: "PICKUP_SHORTAGE",
    sentAt: "2026-06-02T05:05:00.000Z"
  };

  assert.equal(shouldNotify({ subscription, event, lastNotification: recentNotification }), false);
  assert.equal(
    shouldNotify({
      subscription,
      event,
      lastNotification: {
        ...recentNotification,
        sentAt: "2026-06-02T04:50:00.000Z"
      }
    }),
    true
  );
});

test("validateSubscriptionInput rejects unsafe or unsupported subscription values", () => {
  assert.deepEqual(validateSubscriptionInput({ stationId: "" }), {
    ok: false,
    statusCode: 400,
    error: "stationId is required"
  });
  assert.equal(
    validateSubscriptionInput({ stationId: "1;drop", direction: "pickup" }).error,
    "stationId contains invalid characters"
  );
  assert.equal(
    validateSubscriptionInput({ stationId: "1", direction: "depart" }).error,
    "direction must be pickup, return, or both"
  );
  assert.equal(
    validateSubscriptionInput({ stationId: "1", minSeverity: "severe" }).error,
    "minSeverity must be info, warning, or critical"
  );
  assert.equal(
    validateSubscriptionInput({ stationId: "1", cooldownSeconds: 10 }).error,
    "cooldownSeconds must be between 60 and 86400"
  );
});

test("validateSubscriptionInput normalizes safe subscription defaults", () => {
  assert.deepEqual(validateSubscriptionInput({ station_id: " 21 " }), {
    ok: true,
    value: {
      userLabel: "demo-user",
      stationId: "21",
      direction: "pickup",
      minSeverity: "warning",
      thresholdProfile: "baseline",
      cooldownSeconds: 900
    }
  });
});
