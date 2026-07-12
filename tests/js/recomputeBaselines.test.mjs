import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

import Database from "better-sqlite3";

import { initializeSchema } from "../../src/js/database.mjs";
import { recomputeBaselines } from "../../scripts/recompute-baselines.mjs";

const execFileAsync = promisify(execFile);

function clusteredAvailabilityValues() {
  const low = Array.from({ length: 24 }, (_, idx) => 0.02 + idx * (0.06 / 23));
  const mid = Array.from({ length: 24 }, (_, idx) => 0.4 + idx * (0.15 / 23));
  const high = Array.from({ length: 24 }, (_, idx) => 0.8 + idx * (0.15 / 23));
  return [...low, ...mid, ...high];
}

function seedKmeansHistory(dbPath) {
  initializeSchema(dbPath);
  const db = new Database(dbPath);
  try {
    const insert = db.prepare(`
      insert into observations (
        station_id, observed_at_epoch, observed_at_iso, bikes_available,
        mechanical_available, ebikes_available, docks_available, disabled_vehicles,
        disabled_docks, is_installed, is_renting, is_returning, status,
        bike_availability_ratio, dock_availability_ratio, denominator_policy, source
      )
      values (?, ?, ?, ?, ?, ?, ?, 0, 0, 1, 1, 1, 'IN_SERVICE', ?, ?, 'station_capacity', 'kmeans-parity')
    `);
    const baseEpoch = 1780353000; // 2026-06-02 00:30 in Europe/Madrid.
    const write = db.transaction((values) => {
      values.forEach((value, idx) => {
        const epoch = baseEpoch + idx;
        insert.run(
          "kmeans",
          epoch,
          new Date(epoch * 1000).toISOString(),
          Math.round(value * 100),
          Math.round(value * 100),
          0,
          Math.round((1 - value) * 100),
          value,
          1 - value
        );
      });
    });
    write(clusteredAvailabilityValues());
  } finally {
    db.close();
  }
}

function readBikeBaseline(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        `select method, warning_cutoff as warning, critical_cutoff as critical,
                sample_count as sampleCount
         from baselines
         where station_id = 'kmeans'
           and day_type = 'weekday'
           and hour = 0
           and metric = 'bike_availability_ratio'`
      )
      .get();
  } finally {
    db.close();
  }
}

test("recomputeBaselines matches the batch baseline contract used by the admin endpoint", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bicing-recompute-"));
  const dbPath = join(dir, "bicing.sqlite");
  try {
    await execFileAsync("python", [
      "-m",
      "src.python.history_loader",
      "--fixture",
      "tests/fixtures/history_sample.csv",
      "--sqlite",
      dbPath,
      "--chunksize",
      "4"
    ]);

    const result = recomputeBaselines({ sqlite: dbPath, minKmeansSamples: 12 });
    assert.equal(result.observationRows, 8);
    assert.equal(result.baselineRows, 12);

    const db = new Database(dbPath, { readonly: true });
    try {
      const stationBaseline = db
        .prepare(
          `select station_id, day_type, hour, metric, warning_cutoff, critical_cutoff,
                  method, sample_count, denominator_policy
           from baselines
           where station_id = '1'
             and day_type = 'weekday'
             and hour = 0
             and metric = 'bike_availability_ratio'`
        )
        .get();
      assert.deepEqual(stationBaseline, {
        station_id: "1",
        day_type: "weekday",
        hour: 0,
        metric: "bike_availability_ratio",
        warning_cutoff: 0.09047619047619046,
        critical_cutoff: 0.0619047619047619,
        method: "percentile",
        sample_count: 2,
        denominator_policy: "effective_capacity_fallback"
      });

      const globalBaseline = db
        .prepare(
          `select denominator_policy as denominatorPolicy, sample_count as sampleCount
           from baselines
           where station_id = '__global__'
             and day_type = 'weekday'
             and hour = 0
             and metric = 'bike_availability_ratio'`
        )
        .get();
      assert.deepEqual(globalBaseline, {
        denominatorPolicy: "effective_capacity_fallback",
        sampleCount: 4
      });
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recomputeBaselines k-means cutoffs match the Python batch path", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bicing-kmeans-parity-"));
  const jsDbPath = join(dir, "js.sqlite");
  const pyDbPath = join(dir, "py.sqlite");
  try {
    seedKmeansHistory(jsDbPath);
    seedKmeansHistory(pyDbPath);

    const jsResult = recomputeBaselines({ sqlite: jsDbPath, minKmeansSamples: 72 });
    await execFileAsync("python", [
      "-m",
      "src.python.baselines",
      "--sqlite",
      pyDbPath,
      "--min-kmeans-samples",
      "72"
    ]);

    assert.equal(jsResult.observationRows, 72);
    const jsBaseline = readBikeBaseline(jsDbPath);
    const pyBaseline = readBikeBaseline(pyDbPath);

    assert.equal(jsBaseline.method, "kmeans");
    assert.equal(pyBaseline.method, "kmeans");
    assert.equal(jsBaseline.sampleCount, 72);
    assert.equal(pyBaseline.sampleCount, 72);
    assert.ok(Math.abs(jsBaseline.warning - pyBaseline.warning) <= 1e-6);
    assert.ok(Math.abs(jsBaseline.critical - pyBaseline.critical) <= 1e-6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
