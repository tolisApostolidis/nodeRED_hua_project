#!/usr/bin/env node
import { pathToFileURL } from "node:url";

import { BicingDatabase } from "../src/js/database.mjs";

export function parseSeedArgs(argv) {
  const args = { sqlite: "data/bicing.sqlite", userLabel: "demo-commuter" };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--sqlite") args.sqlite = argv[++i];
    else if (argv[i] === "--user-label") args.userLabel = argv[++i];
    else if (!argv[i].startsWith("--")) args.sqlite = argv[i];
  }
  return args;
}

export function seedDemoSubscription(args) {
  const db = new BicingDatabase(args.sqlite);
  try {
    const row = db.db
      .prepare(
        `select s.station_id as stationId, s.name, o.bike_availability_ratio as ratio
         from stations s
         join observations o on o.id = (
           select id from observations oi
           where oi.station_id = s.station_id
           order by oi.observed_at_epoch desc
           limit 1
         )
         where o.is_renting = 1 and o.is_returning = 1
         order by o.bike_availability_ratio asc, cast(s.station_id as integer)
         limit 1`
      )
      .get();
    if (!row) {
      throw new Error("No station observations found. Run npm run sample:fetch first.");
    }
    const subscription = db.createSubscription({
      userLabel: args.userLabel,
      stationId: row.stationId,
      direction: "pickup",
      minSeverity: "warning",
      thresholdProfile: "baseline",
      cooldownSeconds: 60
    });
    return { ok: true, station: row, subscription };
  } finally {
    db.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseSeedArgs(process.argv);
  try {
    console.log(JSON.stringify(seedDemoSubscription(args), null, 2));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
