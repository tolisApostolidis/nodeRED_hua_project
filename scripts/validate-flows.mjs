#!/usr/bin/env node
import { readFile } from "node:fs/promises";

const REQUIRED_HTTP_ENDPOINTS = [
  "/api/health",
  "/api/stations",
  "/api/events",
  "/api/subscriptions",
  "/api/subscriptions",
  "/api/subscriptions/:id",
  "/api/admin/recompute-baselines"
];

const flowsPath = new URL("../nodered/flows.json", import.meta.url);
const raw = await readFile(flowsPath, "utf8");
const nodes = JSON.parse(raw);

const nodeTypes = new Set(nodes.map((node) => node.type));
for (const type of ["tab", "http in", "http response", "function", "exec", "ui_template"]) {
  if (!nodeTypes.has(type)) {
    throw new Error(`Missing Node-RED node type: ${type}`);
  }
}

const endpoints = nodes
  .filter((node) => node.type === "http in")
  .map((node) => node.url)
  .sort();
for (const endpoint of REQUIRED_HTTP_ENDPOINTS) {
  if (!endpoints.includes(endpoint)) {
    throw new Error(`Missing HTTP endpoint in flows.json: ${endpoint}`);
  }
}

const periodicIngest = nodes.find(
  (node) => node.type === "exec" && String(node.command).includes("scripts/live-ingest.mjs")
);
if (!periodicIngest) {
  throw new Error("Missing live-ingest exec node.");
}

console.log(
  JSON.stringify({
    ok: true,
    nodes: nodes.length,
    endpoints
  })
);
