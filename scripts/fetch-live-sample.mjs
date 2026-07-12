#!/usr/bin/env node
import { runLiveIngest } from "./live-ingest.mjs";

const sqlite = process.argv.includes("--sqlite")
  ? process.argv[process.argv.indexOf("--sqlite") + 1]
  : process.argv[2] && !process.argv[2].startsWith("--")
    ? process.argv[2]
    : "data/bicing.sqlite";

runLiveIngest({ sqlite, mqtt: "", dryRun: true })
  .then((stats) => {
    console.log(JSON.stringify(stats, null, 2));
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
