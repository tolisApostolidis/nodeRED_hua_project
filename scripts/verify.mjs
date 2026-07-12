#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";

const projectRoot = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const pythonCommand = process.env.PYTHON ?? "python";
const verifyDb = join(projectRoot, "data", "verify-bicing.sqlite");
const logPath = join(projectRoot, "data", "verification-log.txt");
const log = [];

function stamp() {
  return new Date().toISOString();
}

function append(line = "") {
  log.push(line);
  process.stdout.write(`${line}\n`);
}

function runStep(label, command, args, options = {}) {
  append("");
  append(`## ${label}`);
  append(`$ ${[command, ...args].join(" ")}`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      env: process.env,
      shell: process.platform === "win32",
      ...options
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
      log.push(output.trimEnd());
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

async function schemaSanity() {
  append("");
  append("## SQLite schema sanity");
  const db = new Database(verifyDb, { readonly: true });
  try {
    const expectedTables = [
      "stations",
      "observations",
      "baselines",
      "subscriptions",
      "events",
      "notifications"
    ];
    const counts = {};
    for (const table of expectedTables) {
      counts[table] = db.prepare(`select count(*) as count from ${table}`).get().count;
    }
    const latestObservation = db
      .prepare("select max(observed_at_iso) as latest from observations")
      .get().latest;
    const summary = { ok: true, db: "data/verify-bicing.sqlite", counts, latestObservation };
    append(JSON.stringify(summary, null, 2));
    if (counts.stations <= 0 || counts.observations <= 0 || counts.events <= 0) {
      throw new Error("Expected live fetch to store stations, observations, and events.");
    }
  } finally {
    db.close();
  }
}

async function main() {
  await mkdir(join(projectRoot, "data"), { recursive: true });
  await mkdir(join(projectRoot, "data"), { recursive: true });
  await removeSqliteFamily(verifyDb);

  append(`# Bicing verification transcript`);
  append(`started_at=${stamp()}`);
  append(`workspace_root=${projectRoot}`);

  try {
    await runStep("JavaScript unit tests", npmCommand, ["run", "test:js"]);
    await runStep("Python unit tests", npmCommand, ["run", "test:py"]);
    await runStep("Node-RED flow validator", npmCommand, ["run", "lint:flows"]);
    await runStep("Live GBFS sample fetch", "node", [
      "scripts/fetch-live-sample.mjs",
      "--sqlite",
      "data/verify-bicing.sqlite"
    ]);
    await runStep("Baseline recompute on verification DB", pythonCommand, [
      "-m",
      "src.python.baselines",
      "--sqlite",
      "data/verify-bicing.sqlite",
      "--min-kmeans-samples",
      "72"
    ]);
    await schemaSanity();
    append("");
    append(`completed_at=${stamp()}`);
    append("verification_status=passed");
  } catch (error) {
    append("");
    append(`failed_at=${stamp()}`);
    append(`verification_status=failed`);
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
