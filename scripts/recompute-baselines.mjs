#!/usr/bin/env node
import { initializeSchema } from "../src/js/database.mjs";
import Database from "better-sqlite3";
import { pathToFileURL } from "node:url";

const BARCELONA_TIME_ZONE = "Europe/Madrid";
const GLOBAL_BASELINE_STATION_ID = "__global__";
const METRICS = ["bike_availability_ratio", "dock_availability_ratio"];
const BARCELONA_TIME_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: BARCELONA_TIME_ZONE,
  weekday: "short",
  hour: "2-digit",
  hourCycle: "h23"
});

function parseArgs(argv) {
  const args = { sqlite: "data/bicing.sqlite", minKmeansSamples: 72 };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--sqlite") args.sqlite = argv[++i];
    else if (argv[i] === "--min-kmeans-samples") args.minKmeansSamples = Number(argv[++i]);
  }
  return args;
}

function dayType(epochSeconds) {
  const parts = Object.fromEntries(
    BARCELONA_TIME_FORMATTER.formatToParts(new Date(epochSeconds * 1000)).map((part) => [
      part.type,
      part.value
    ])
  );
  return parts.weekday === "Sat" || parts.weekday === "Sun" ? "weekend" : "weekday";
}

function hour(epochSeconds) {
  const parts = Object.fromEntries(
    BARCELONA_TIME_FORMATTER.formatToParts(new Date(epochSeconds * 1000)).map((part) => [
      part.type,
      part.value
    ])
  );
  return Number(parts.hour);
}

function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] === undefined
    ? sorted[base]
    : sorted[base] + rest * (sorted[base + 1] - sorted[base]);
}

function kmeans1d(values, k = 3, iterations = 50) {
  let centers = [quantile(values, 0.1), quantile(values, 0.5), quantile(values, 0.9)];
  for (let i = 0; i < iterations; i += 1) {
    const groups = Array.from({ length: k }, () => []);
    for (const value of values) {
      const index = centers
        .map((center, idx) => [Math.abs(value - center), idx])
        .sort((a, b) => a[0] - b[0])[0][1];
      groups[index].push(value);
    }
    centers = groups.map((group, idx) =>
      group.length ? group.reduce((sum, value) => sum + value, 0) / group.length : centers[idx]
    );
  }
  return centers.sort((a, b) => a - b);
}

function cutoffs(values, minKmeansSamples) {
  const clean = values.filter((value) => Number.isFinite(value) && value >= 0 && value <= 1);
  const unique = new Set(clean.map((value) => value.toFixed(6)));
  if (clean.length >= minKmeansSamples && unique.size >= 3) {
    const centers = kmeans1d(clean);
    return {
      method: "kmeans",
      critical: (centers[0] + centers[1]) / 2,
      warning: (centers[1] + centers[2]) / 2
    };
  }
  return {
    method: "percentile",
    critical: quantile(clean, 0.05),
    warning: quantile(clean, 0.15)
  };
}

function denominatorPolicy(policies) {
  const unique = [...new Set(policies.filter(Boolean))];
  if (unique.length === 1) return unique[0];
  if (unique.length > 1) return "mixed";
  return "station_capacity";
}

function pushGroup(groups, policies, keyParts, value, policy) {
  const key = keyParts.join("|");
  if (!groups.has(key)) groups.set(key, []);
  if (!policies.has(key)) policies.set(key, []);
  groups.get(key).push(Number(value));
  policies.get(key).push(String(policy ?? "station_capacity"));
}

export function recomputeBaselines({ sqlite, minKmeansSamples = 72 }) {
  initializeSchema(sqlite);
  const db = new Database(sqlite);
  try {
    const rows = db
      .prepare(
        `select station_id, observed_at_epoch, bike_availability_ratio,
                dock_availability_ratio, denominator_policy
         from observations
         where is_installed = 1`
      )
      .all();
    const groups = new Map();
    const policies = new Map();
    for (const row of rows) {
      const groupDayType = dayType(row.observed_at_epoch);
      const groupHour = hour(row.observed_at_epoch);
      for (const metric of METRICS) {
        pushGroup(
          groups,
          policies,
          [row.station_id, groupDayType, groupHour, metric],
          row[metric],
          row.denominator_policy
        );
        pushGroup(
          groups,
          policies,
          [GLOBAL_BASELINE_STATION_ID, groupDayType, groupHour, metric],
          row[metric],
          row.denominator_policy
        );
      }
    }

    const insert = db.prepare(
      `insert into baselines (
        station_id, day_type, hour, metric, warning_cutoff,
        critical_cutoff, method, sample_count, denominator_policy
      )
      values (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const write = db.transaction(() => {
      db.prepare("delete from baselines").run();
      for (const [key, values] of groups.entries()) {
        const [stationId, groupDayType, groupHour, metric] = key.split("|");
        const result = cutoffs(values, minKmeansSamples);
        insert.run(
          stationId,
          groupDayType,
          Number(groupHour),
          metric,
          Math.max(0, Math.min(1, result.warning)),
          Math.max(0, Math.min(1, result.critical)),
          result.method,
          values.length,
          denominatorPolicy(policies.get(key) ?? [])
        );
      }
    });
    write();
    return { baselineRows: groups.size, observationRows: rows.length };
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv);
  try {
    console.log(JSON.stringify({ ok: true, ...recomputeBaselines(args) }));
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error.message }));
    process.exitCode = 1;
  }
}
