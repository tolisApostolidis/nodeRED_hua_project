#!/usr/bin/env node
import mqtt from "mqtt";
import { pathToFileURL } from "node:url";

import { BicingDatabase } from "../src/js/database.mjs";
import { classifyStationEvents } from "../src/js/eventRules.mjs";
import { normalizeLiveSnapshot } from "../src/js/normalization.mjs";
import {
  buildMqttTopic,
  matchSubscriptions,
  shouldNotify
} from "../src/js/subscriptions.mjs";

const GBFS_BASE = "https://barcelona.publicbikesystem.net/customer/gbfs/v3.0";
const DEFAULT_OPTIONS = {
  sqlite: "data/bicing.sqlite",
  mqtt: "",
  dryRun: false,
  stationInformationUrl: `${GBFS_BASE}/station_information`,
  stationStatusUrl: `${GBFS_BASE}/station_status`
};

export function resolveIngestOptions(options = {}) {
  return { ...DEFAULT_OPTIONS, ...options };
}

function parseArgs(argv) {
  const args = { ...DEFAULT_OPTIONS };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--sqlite") args.sqlite = argv[++i];
    else if (arg === "--mqtt") args.mqtt = argv[++i];
    else if (arg === "--station-information-url") args.stationInformationUrl = argv[++i];
    else if (arg === "--station-status-url") args.stationStatusUrl = argv[++i];
  }
  return args;
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "bicing-lambda/1.0" }
  });
  if (!response.ok) {
    throw new Error(`Fetch failed for ${url}: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

function connectMqtt(url) {
  if (!url) return null;
  return mqtt.connect(url, { clientId: `bicing-ingest-${process.pid}`, reconnectPeriod: 0 });
}

function publish(client, topic, payload) {
  if (!client) return Promise.resolve();
  return new Promise((resolve, reject) => {
    client.publish(topic, JSON.stringify(payload), { qos: 0, retain: false }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

export async function runLiveIngest(options) {
  options = resolveIngestOptions(options);
  const fetchedAt = new Date().toISOString();
  const [stationInformation, stationStatus] = await Promise.all([
    fetchJson(options.stationInformationUrl),
    fetchJson(options.stationStatusUrl)
  ]);

  const { stations, observations } = normalizeLiveSnapshot({
    stationInformation,
    stationStatus,
    fetchedAt
  });

  const db = new BicingDatabase(options.sqlite);
  const client = options.dryRun ? null : connectMqtt(options.mqtt);
  const stats = {
    stations: stations.length,
    observations: observations.length,
    events: 0,
    notifications: 0,
    fetchedAt
  };

  try {
    db.upsertStations(stations);
    db.insertObservations(observations);

    const subscriptions = db.getSubscriptions();
    const stationById = new Map(stations.map((station) => [station.id, station]));
    for (const observation of observations) {
      const station = stationById.get(observation.stationId);
      if (!station) continue;
      const baselines = db.getBaselines(observation.stationId);
      const events = classifyStationEvents({ station, observation, baselines });
      for (const event of events) {
        db.insertEvent(event);
        stats.events += 1;
        const matchedSubscriptions = matchSubscriptions({ event, subscriptions });
        for (const subscription of matchedSubscriptions) {
          const lastNotification = db.getLastNotification({
            subscriptionId: subscription.id,
            stationId: event.station.id,
            eventType: event.type
          });
          if (!shouldNotify({ subscription, event, lastNotification })) continue;

          const mqttTopic = buildMqttTopic({
            stationId: event.station.id,
            eventType: event.type
          });
          const payload = {
            subscription,
            event,
            mqttTopic
          };
          await publish(client, mqttTopic, payload);
          db.recordNotification({
            subscription,
            event,
            mqttTopic,
            payload,
            sentAt: new Date().toISOString()
          });
          stats.notifications += 1;
        }
      }
    }
  } finally {
    db.close();
    if (client) client.end(true);
  }

  return stats;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = parseArgs(process.argv);
  runLiveIngest(options)
    .then((stats) => {
      console.log(JSON.stringify({ ok: true, ...stats }));
    })
    .catch((error) => {
      console.error(JSON.stringify({ ok: false, error: error.message }));
      process.exitCode = 1;
    });
}
