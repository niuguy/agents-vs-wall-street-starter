import assert from "node:assert/strict";
import test from "node:test";

import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { loadChallengeCompanies } from "../src/data/event-bundle.mjs";
import { evaluateSourceFreshness } from "../src/validation/freshness.mjs";

const AS_OF = "2026-08-14";
let contextPromise;

async function context() {
  contextPromise ??= Promise.all([buildDocumentInventory(), loadChallengeCompanies()]);
  const [inventory, companies] = await contextPromise;
  return { inventory, companies };
}

test("no live provider is an explicit successful offline fallback", async () => {
  const { inventory, companies } = await context();
  const result = await evaluateSourceFreshness({ companies, inventory, asOf: AS_OF });
  assert.equal(result.mode, "DECLARED_OFFLINE_FALLBACK");
  assert.deepEqual(result.rerunTickers, []);
  assert.ok(result.results.every((item) => item.status === "WARN" && /offline fallback/i.test(item.message)));
});

test("live-source outage is visible and retains the frozen-corpus fallback", async () => {
  const { inventory, companies } = await context();
  const result = await evaluateSourceFreshness({
    companies,
    inventory,
    asOf: AS_OF,
    liveEventProvider: async () => { throw new Error("simulated timeout"); },
  });
  assert.deepEqual(result.rerunTickers, []);
  assert.ok(result.results.every((item) => item.status === "WARN"));
  assert.ok(result.results.every((item) => /simulated timeout/.test(item.message)));
});

test("a newer material update invalidates only the affected company", async () => {
  const { inventory, companies } = await context();
  const result = await evaluateSourceFreshness({
    companies,
    inventory,
    asOf: AS_OF,
    liveEventProvider: async ({ ticker }) => ticker === "DE"
      ? [{ publishedAt: "2026-07-30", material: true, kind: "guidance update" }]
      : [],
  });
  assert.deepEqual(result.rerunTickers, ["DE"]);
  assert.equal(result.results.find((item) => item.scopeId === "DE").status, "FAIL");
  assert.ok(result.results.filter((item) => item.scopeId !== "DE").every((item) => item.status === "PASS"));
});

test("a stale or empty offline corpus fails closed", async () => {
  const { companies } = await context();
  const result = await evaluateSourceFreshness({
    companies: [companies[0]],
    inventory: { find: () => [] },
    asOf: AS_OF,
  });
  assert.deepEqual(result.rerunTickers, ["HD"]);
  assert.equal(result.results[0].status, "FAIL");
});
