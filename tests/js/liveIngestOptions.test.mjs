import test from "node:test";
import assert from "node:assert/strict";

import { resolveIngestOptions } from "../../scripts/live-ingest.mjs";

test("resolveIngestOptions fills GBFS endpoint defaults for programmatic calls", () => {
  const options = resolveIngestOptions({
    sqlite: "data/live-sample.sqlite",
    mqtt: "",
    dryRun: true
  });

  assert.equal(options.stationInformationUrl, "https://barcelona.publicbikesystem.net/customer/gbfs/v3.0/station_information");
  assert.equal(options.stationStatusUrl, "https://barcelona.publicbikesystem.net/customer/gbfs/v3.0/station_status");
  assert.equal(options.sqlite, "data/live-sample.sqlite");
  assert.equal(options.dryRun, true);
});
