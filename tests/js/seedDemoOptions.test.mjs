import test from "node:test";
import assert from "node:assert/strict";

import { parseSeedArgs } from "../../scripts/seed-demo-subscription.mjs";

test("parseSeedArgs accepts both --sqlite and positional sqlite paths", () => {
  assert.equal(
    parseSeedArgs(["node", "seed", "--sqlite", "data/a.sqlite"]).sqlite,
    "data/a.sqlite"
  );
  assert.equal(parseSeedArgs(["node", "seed", "data/b.sqlite"]).sqlite, "data/b.sqlite");
});
