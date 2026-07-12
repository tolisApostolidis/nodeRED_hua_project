#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";

import { BicingDatabase } from "../src/js/database.mjs";
import { classifyStationEvents } from "../src/js/eventRules.mjs";
import { normalizeLiveSnapshot } from "../src/js/normalization.mjs";
import { buildMqttTopic, matchSubscriptions } from "../src/js/subscriptions.mjs";

const projectRoot = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const pythonCommand = process.env.PYTHON ?? "python";
const offlineDb = join(projectRoot, "data", "offline-verify-bicing.sqlite");
const logPath = join(projectRoot, "data", "offline-verification-log.txt");
const log = [];

function stamp() {
  return new Date().toISOString();
}

function append(line = "") {
  log.push(line);
  process.stdout.write(`${line}\n`);
}

function runStep(label, command, args) {
  append("");
  append(`## ${label}`);
  append(`$ ${[command, ...args].join(" ")}`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      env: process.env,
      shell: process.platform === "win32"
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stdout.write(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stderr.write(text);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      append(`exit_code=${code}`);
      if (output.trim()) log.push(output.trimEnd());
      if (code === 0) resolve();
      else reject(new Error(`${label} failed with exit code ${code}`));
    });
  });
}

async function removeSqliteFamily(path) {
  await rm(path, { force: true });
  await rm(`${path}-wal`, { force: true });
  await rm(`${path}-shm`, { force: true });
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function schemaCounts(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const tables = ["stations", "observations", "baselines", "subscriptions", "events", "notifications"];
    return Object.fromEntries(
      tables.map((table) => [table, db.prepare(`select count(*) as count from ${table}`).get().count])
    );
  } finally {
    db.close();
  }
}

async function offlineScenario() {
  append("");
  append("## Offline fixture scenario");
  const stationInformation = await readJson(
    join(projectRoot, "tests", "fixtures", "station_information.sample.json")
  );
  const stationStatus = await readJson(
    join(projectRoot, "tests", "fixtures", "station_status.sample.json")
  );
  const snapshot = normalizeLiveSnapshot({
    stationInformation,
    stationStatus,
    fetchedAt: "2026-06-02T05:13:47.000Z"
  });

  const db = new BicingDatabase(offlineDb);
  try {
    db.upsertStations(snapshot.stations);
    db.insertObservations(snapshot.observations, "gbfs-fixture");

    const station = db.getStation("1");
    const observation = snapshot.observations.find((item) => item.stationId === "1");
    const events = classifyStationEvents({
      station,
      observation,
      baselines: db.getBaselines("1")
    });
    if (!events.length) {
      throw new Error("Fixture scenario did not produce an event.");
    }

    const event = events[0];
    db.insertEvent(event);
    const subscription = db.createSubscription({
      userLabel: "offline-demo",
      stationId: "1",
      direction: "pickup",
      minSeverity: "warning",
      cooldownSeconds: 600
    });
    const matches = matchSubscriptions({ event, subscriptions: db.getSubscriptions() });
    if (!matches.some((item) => item.id === subscription.id)) {
      throw new Error("Fixture subscription did not match the generated event.");
    }

    const mqttTopic = buildMqttTopic({ stationId: event.station.id, eventType: event.type });
    const mqttPayload = {
      event_id: event.id,
      station_id: event.station.id,
      event_type: event.type,
      severity: event.severity,
      observed_at: event.observedAt,
      rule_version: event.ruleVersion,
      baseline: event.baseline,
      values: event.values,
      subscription_id: subscription.id
    };
    db.recordNotification({
      subscription,
      event,
      mqttTopic,
      payload: mqttPayload,
      sentAt: event.observedAt
    });

    const summary = {
      ok: true,
      stations: snapshot.stations.length,
      observations: snapshot.observations.length,
      eventType: event.type,
      severity: event.severity,
      baselineFallbackLevel: event.baseline.fallbackLevel,
      denominatorPolicy: event.baseline.denominatorPolicy,
      mqttTopic,
      mqttPayloadKeys: Object.keys(mqttPayload).sort(),
      counts: schemaCounts(offlineDb)
    };
    append(JSON.stringify(summary, null, 2));
  } finally {
    db.close();
  }
}

async function main() {
  await mkdir(join(projectRoot, "data"), { recursive: true });
  await mkdir(join(projectRoot, "data"), { recursive: true });
  await removeSqliteFamily(offlineDb);

  append("# Bicing offline verification transcript");
  append(`started_at=${stamp()}`);
  append(`workspace_root=${projectRoot}`);
  append("network_required=false");

  try {
    await runStep("JavaScript unit tests", npmCommand, ["run", "test:js"]);
    await runStep("Python unit tests", npmCommand, ["run", "test:py"]);
    await runStep("Node-RED flow validator", npmCommand, ["run", "lint:flows"]);
    await runStep("Fixture history import", pythonCommand, [
      "-m",
      "src.python.history_loader",
      "--fixture",
      "tests/fixtures/history_sample.csv",
      "--sqlite",
      "data/offline-verify-bicing.sqlite",
      "--chunksize",
      "4"
    ]);
    await runStep("Fixture baseline recompute", pythonCommand, [
      "-m",
      "src.python.baselines",
      "--sqlite",
      "data/offline-verify-bicing.sqlite",
      "--min-kmeans-samples",
      "12"
    ]);
    await offlineScenario();
    append("");
    append(`completed_at=${stamp()}`);
    append("verification_status=passed");
  } catch (error) {
    append("");
    append(`failed_at=${stamp()}`);
    append("verification_status=failed");
    append(`error=${error.message}`);
    throw error;
  } finally {
    await writeFile(logPath, `${log.join("\n")}\n`, "utf8");
    append(`log_written=${logPath}`);
  }
}

main().catch(() => {
  process.exitCode = 1;
});
