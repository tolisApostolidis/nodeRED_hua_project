#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import mqtt from "mqtt";

const projectRoot = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const dockerCommand = process.platform === "win32" ? "docker.exe" : "docker";
const logPath = join(projectRoot, "data", "demo-e2e-log.json");
const apiBase = process.env.BICING_API_BASE ?? "http://localhost:1880";
const mqttUrl = process.env.BICING_MQTT_URL ?? "mqtt://localhost:1883";

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: projectRoot, shell: false });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${command} ${args.join(" ")} failed with exit code ${code}`));
    });
  });
}

async function getJson(path) {
  const response = await fetch(`${apiBase}${path}`);
  if (!response.ok) throw new Error(`${path} returned ${response.status}`);
  return response.json();
}

async function postJson(path, body) {
  const response = await fetch(`${apiBase}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const json = await response.json();
  if (!response.ok) {
    throw new Error(`${path} returned ${response.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function waitForHealth(timeoutMs = 120_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const health = await getJson("/api/health");
      if (health.ok) return health;
    } catch {
      // Service still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  throw new Error("Timed out waiting for Node-RED health endpoint.");
}

function directionForEvent(type) {
  if (type === "RETURN_SHORTAGE") return "return";
  if (type === "STATION_OFFLINE") return "both";
  return "pickup";
}

function waitForMqttMessage(topicFilter, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(mqttUrl, {
      clientId: `bicing-demo-e2e-${process.pid}`,
      reconnectPeriod: 0
    });
    const timer = setTimeout(() => {
      client.end(true);
      reject(new Error(`Timed out waiting for MQTT message on ${topicFilter}`));
    }, timeoutMs);

    client.on("error", (error) => {
      clearTimeout(timer);
      client.end(true);
      reject(error);
    });
    client.on("connect", () => {
      client.subscribe(topicFilter, { qos: 0 });
    });
    client.on("message", (topic, payload) => {
      clearTimeout(timer);
      client.end(true);
      resolve({ topic, payload: JSON.parse(payload.toString()) });
    });
  });
}

async function main() {
  const documentation = {
    startedAt: new Date().toISOString(),
    apiBase,
    mqttUrl,
    steps: []
  };
  await mkdir(join(projectRoot, "data"), { recursive: true });

  await run(dockerCommand, ["compose", "up", "-d", "--build"]);
  documentation.steps.push({ step: "docker compose up -d --build", ok: true });

  const health = await waitForHealth();
  documentation.healthBefore = health;

  await run(dockerCommand, [
    "compose",
    "exec",
    "-T",
    "node-red",
    "node",
    "/workspace/scripts/live-ingest.mjs",
    "--sqlite",
    "/data/bicing-data/bicing.sqlite",
    "--mqtt",
    "mqtt://mosquitto:1883"
  ]);
  documentation.steps.push({ step: "initial live ingest inside Docker", ok: true });

  const events = await getJson("/api/events?limit=100");
  const event = events.events.find((item) =>
    ["PICKUP_SHORTAGE", "RETURN_SHORTAGE", "STATION_OFFLINE"].includes(item.type)
  );
  if (!event) throw new Error("No shortage/offline event found after live ingest.");
  documentation.seedEvent = {
    id: event.id,
    stationId: event.stationId,
    type: event.type,
    severity: event.severity
  };

  const subscriptionResponse = await postJson("/api/subscriptions", {
    userLabel: "demo-e2e-commuter",
    stationId: event.stationId,
    direction: directionForEvent(event.type),
    minSeverity: event.severity === "critical" ? "warning" : event.severity,
    thresholdProfile: "baseline",
    cooldownSeconds: 60
  });
  documentation.subscription = subscriptionResponse.subscription;

  const mqttPromise = waitForMqttMessage("bicing/alerts/#");
  await run(dockerCommand, [
    "compose",
    "exec",
    "-T",
    "node-red",
    "node",
    "/workspace/scripts/live-ingest.mjs",
    "--sqlite",
    "/data/bicing-data/bicing.sqlite",
    "--mqtt",
    "mqtt://mosquitto:1883"
  ]);
  documentation.mqttMessage = await mqttPromise;
  documentation.completedAt = new Date().toISOString();
  documentation.status = "passed";

  await writeFile(logPath, `${JSON.stringify(documentation, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(documentation, null, 2));
  console.log(`demo_log=${logPath}`);
}

main().catch(async (error) => {
  const failed = {
    status: "failed",
    failedAt: new Date().toISOString(),
    error: error.message
  };
  await mkdir(join(projectRoot, "data"), { recursive: true });
  await writeFile(logPath, `${JSON.stringify(failed, null, 2)}\n`, "utf8");
  console.error(error);
  process.exitCode = 1;
});
