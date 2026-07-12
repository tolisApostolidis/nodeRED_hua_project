import Database from "better-sqlite3";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";

import { buildMqttTopic, validateSubscriptionInput } from "./subscriptions.mjs";

export const SCHEMA = [
  `create table if not exists stations (
    station_id text primary key,
    name text not null default '',
    address text not null default '',
    lat real,
    lon real,
    capacity integer not null default 0,
    is_charging_station integer not null default 0,
    updated_at text not null default current_timestamp
  )`,
  `create table if not exists observations (
    id integer primary key autoincrement,
    station_id text not null,
    observed_at_epoch integer not null,
    observed_at_iso text not null,
    bikes_available integer not null,
    mechanical_available integer not null default 0,
    ebikes_available integer not null default 0,
    docks_available integer not null,
    disabled_vehicles integer not null default 0,
    disabled_docks integer not null default 0,
    is_installed integer not null,
    is_renting integer not null,
    is_returning integer not null,
    status text not null default '',
    bike_availability_ratio real not null,
    dock_availability_ratio real not null,
    denominator_policy text not null default 'station_capacity',
    source text not null,
    inserted_at text not null default current_timestamp,
    unique(station_id, observed_at_epoch, source)
  )`,
  `create index if not exists idx_observations_station_time
   on observations(station_id, observed_at_epoch)`,
  `create table if not exists baselines (
    station_id text not null,
    day_type text not null,
    hour integer not null,
    metric text not null,
    warning_cutoff real not null,
    critical_cutoff real not null,
    method text not null,
    sample_count integer not null,
    denominator_policy text not null default 'station_capacity',
    computed_at text not null default current_timestamp,
    primary key(station_id, day_type, hour, metric)
  )`,
  `create table if not exists subscriptions (
    id integer primary key autoincrement,
    user_label text not null,
    station_id text not null,
    direction text not null check(direction in ('pickup', 'return', 'both')),
    min_severity text not null check(min_severity in ('info', 'warning', 'critical')),
    threshold_profile text not null default 'baseline',
    cooldown_seconds integer not null default 900,
    mqtt_topic text not null,
    created_at text not null default current_timestamp
  )`,
  `create table if not exists events (
    event_id text primary key,
    station_id text not null,
    event_type text not null,
    severity text not null,
    observed_at text not null,
    payload_json text not null,
    inserted_at text not null default current_timestamp
  )`,
  `create table if not exists notifications (
    id integer primary key autoincrement,
    subscription_id integer not null,
    event_id text not null,
    station_id text not null,
    event_type text not null,
    mqtt_topic text not null,
    sent_at text not null,
    payload_json text not null
  )`
];

function asInt(value) {
  return value ? 1 : 0;
}

function epochSeconds(isoValue) {
  return Math.floor(new Date(isoValue).getTime() / 1000);
}

function ensureColumn(db, table, column, definition) {
  const existing = db.prepare(`pragma table_info(${table})`).all();
  if (!existing.some((row) => row.name === column)) {
    db.prepare(`alter table ${table} add column ${column} ${definition}`).run();
  }
}

function rowToStation(row) {
  return {
    id: row.station_id,
    name: row.name,
    address: row.address,
    lat: row.lat,
    lon: row.lon,
    capacity: row.capacity,
    isChargingStation: Boolean(row.is_charging_station)
  };
}

function rowToSubscription(row) {
  return {
    id: row.id,
    userLabel: row.user_label,
    stationId: row.station_id,
    direction: row.direction,
    minSeverity: row.min_severity,
    thresholdProfile: row.threshold_profile,
    cooldownSeconds: row.cooldown_seconds,
    mqttTopic: row.mqtt_topic,
    createdAt: row.created_at
  };
}

export function initializeSchema(dbPath) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  try {
    db.pragma("journal_mode = WAL");
    for (const statement of SCHEMA) db.prepare(statement).run();
    ensureColumn(db, "observations", "denominator_policy", "text not null default 'station_capacity'");
    ensureColumn(db, "baselines", "denominator_policy", "text not null default 'station_capacity'");
  } finally {
    db.close();
  }
}

export class BicingDatabase {
  constructor(dbPath) {
    initializeSchema(dbPath);
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
  }

  close() {
    this.db.close();
  }

  upsertStations(stations) {
    const statement = this.db.prepare(`
      insert into stations (
        station_id, name, address, lat, lon, capacity, is_charging_station, updated_at
      )
      values (@id, @name, @address, @lat, @lon, @capacity, @isChargingStation, current_timestamp)
      on conflict(station_id) do update set
        name = excluded.name,
        address = excluded.address,
        lat = excluded.lat,
        lon = excluded.lon,
        capacity = excluded.capacity,
        is_charging_station = excluded.is_charging_station,
        updated_at = current_timestamp
    `);
    const transaction = this.db.transaction((items) => {
      for (const station of items) {
        statement.run({
          ...station,
          isChargingStation: asInt(station.isChargingStation)
        });
      }
    });
    transaction(stations);
  }

  insertObservations(observations, source = "gbfs-live") {
    const statement = this.db.prepare(`
      insert or ignore into observations (
        station_id, observed_at_epoch, observed_at_iso, bikes_available,
        mechanical_available, ebikes_available, docks_available, disabled_vehicles,
        disabled_docks, is_installed, is_renting, is_returning, status,
        bike_availability_ratio, dock_availability_ratio, denominator_policy, source
      )
      values (
        @stationId, @observedAtEpoch, @observedAt, @bikesAvailable,
        @mechanicalAvailable, @ebikesAvailable, @docksAvailable, @disabledVehicles,
        @disabledDocks, @isInstalled, @isRenting, @isReturning, @status,
        @bikeAvailabilityRatio, @dockAvailabilityRatio, @denominatorPolicy, @source
      )
    `);
    const transaction = this.db.transaction((items) => {
      for (const observation of items) {
        statement.run({
          ...observation,
          observedAtEpoch: epochSeconds(observation.observedAt),
          disabledVehicles: observation.disabledVehicles ?? 0,
          disabledDocks: observation.disabledDocks ?? 0,
          status: observation.status ?? "",
          denominatorPolicy: observation.denominatorPolicy ?? "station_capacity",
          isInstalled: asInt(observation.isInstalled),
          isRenting: asInt(observation.isRenting),
          isReturning: asInt(observation.isReturning),
          source
        });
      }
    });
    transaction(observations);
  }

  getStations() {
    return this.db
      .prepare("select * from stations order by cast(station_id as integer), station_id")
      .all()
      .map(rowToStation);
  }

  getStation(stationId) {
    const row = this.db.prepare("select * from stations where station_id = ?").get(String(stationId));
    return row ? rowToStation(row) : null;
  }

  getBaselines(stationId) {
    return this.db
      .prepare(
        `select station_id as stationId, day_type as dayType, hour, metric,
                warning_cutoff as warningCutoff, critical_cutoff as criticalCutoff,
                method, sample_count as sampleCount,
                denominator_policy as denominatorPolicy
         from baselines
         where station_id in (?, '__global__')`
      )
      .all(String(stationId));
  }

  insertEvent(event) {
    const payload = event.payload ?? event;
    this.db
      .prepare(
        `insert or ignore into events (
          event_id, station_id, event_type, severity, observed_at, payload_json
        )
        values (?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.id,
        String(event.station.id),
        event.type,
        event.severity,
        event.observedAt,
        JSON.stringify(payload)
      );
  }

  getRecentEvents({ stationId = null, severity = null, limit = 100 } = {}) {
    const filters = [];
    const params = {};
    if (stationId) {
      filters.push("station_id = @stationId");
      params.stationId = String(stationId);
    }
    if (severity) {
      filters.push("severity = @severity");
      params.severity = severity;
    }
    params.limit = Number(limit);
    const where = filters.length ? `where ${filters.join(" and ")}` : "";
    return this.db
      .prepare(
        `select event_id, station_id, event_type, severity, observed_at, payload_json
         from events
         ${where}
         order by observed_at desc
         limit @limit`
      )
      .all(params)
      .map((row) => ({
        id: row.event_id,
        stationId: row.station_id,
        type: row.event_type,
        severity: row.severity,
        observedAt: row.observed_at,
        payload: JSON.parse(row.payload_json)
      }));
  }

  getSubscriptions() {
    return this.db
      .prepare("select * from subscriptions order by created_at desc, id desc")
      .all()
      .map(rowToSubscription);
  }

  createSubscription(subscription) {
    const validation = validateSubscriptionInput(subscription);
    if (!validation.ok) {
      throw new TypeError(validation.error);
    }
    const normalized = {
      ...validation.value,
      mqttTopic: subscription.mqttTopic
    };
    const mqttTopic =
      normalized.mqttTopic ??
      buildMqttTopic({
        stationId: normalized.stationId,
        eventType:
          normalized.direction === "return"
            ? "RETURN_SHORTAGE"
            : normalized.direction === "both"
              ? "+"
              : "PICKUP_SHORTAGE"
      });
    const result = this.db
      .prepare(
        `insert into subscriptions (
          user_label, station_id, direction, min_severity, threshold_profile,
          cooldown_seconds, mqtt_topic
        )
        values (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        normalized.userLabel,
        normalized.stationId,
        normalized.direction,
        normalized.minSeverity,
        normalized.thresholdProfile,
        normalized.cooldownSeconds,
        mqttTopic
      );
    return this.getSubscription(result.lastInsertRowid);
  }

  getSubscription(id) {
    const row = this.db.prepare("select * from subscriptions where id = ?").get(Number(id));
    return row ? rowToSubscription(row) : null;
  }

  deleteSubscription(id) {
    const result = this.db.prepare("delete from subscriptions where id = ?").run(Number(id));
    return result.changes;
  }

  getLastNotification({ subscriptionId, stationId, eventType }) {
    const row = this.db
      .prepare(
        `select subscription_id as subscriptionId, station_id as stationId,
                event_type as eventType, sent_at as sentAt
         from notifications
         where subscription_id = ? and station_id = ? and event_type = ?
         order by sent_at desc
         limit 1`
      )
      .get(Number(subscriptionId), String(stationId), eventType);
    return row ?? null;
  }

  recordNotification({ subscription, event, mqttTopic, payload, sentAt }) {
    this.db
      .prepare(
        `insert into notifications (
          subscription_id, event_id, station_id, event_type, mqtt_topic, sent_at, payload_json
        )
        values (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        Number(subscription.id),
        event.id,
        String(event.station.id),
        event.type,
        mqttTopic,
        sentAt,
        JSON.stringify(payload)
      );
  }
}
