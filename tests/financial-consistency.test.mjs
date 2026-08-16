import assert from "node:assert/strict";
import test from "node:test";

import {
  checkProfitTaxSharesEps,
  checkRevenueMarginProfit,
  checkSegmentsToEnterprise,
  checkYtdReconciliation,
} from "../src/validation/financial-consistency.mjs";

test("revenue, margin and profit fixtures reconcile and reject inconsistency", () => {
  assert.equal(checkRevenueMarginProfit({ revenue: 1_000, marginPercent: 20, profit: 200 }).pass, true);
  const inconsistent = checkRevenueMarginProfit({ revenue: 1_000, marginPercent: 20, profit: 260 });
  assert.equal(inconsistent.pass, false);
  assert.ok(inconsistent.relativeError > 0.25);
});

test("profit, tax, shares and EPS preserve dollars versus pence", () => {
  assert.equal(checkProfitTaxSharesEps({
    preTaxProfit: 100,
    taxRatePercent: 25,
    dilutedShares: 50,
    eps: 1.5,
    epsUnit: "USD / share",
  }).pass, true);
  assert.equal(checkProfitTaxSharesEps({
    preTaxProfit: 30,
    taxRatePercent: 50,
    dilutedShares: 1_500,
    eps: 1,
    epsUnit: "GBp",
  }).pass, true);
  assert.equal(checkProfitTaxSharesEps({
    preTaxProfit: 30,
    taxRatePercent: 50,
    dilutedShares: 1_500,
    eps: 0.01,
    epsUnit: "GBp",
  }).pass, false);
});

test("YTD and segment fixtures fail when components do not reconcile", () => {
  assert.equal(checkYtdReconciliation({ fullYear: 100, yearToDate: 60, remaining: 40 }).pass, true);
  assert.equal(checkYtdReconciliation({ fullYear: 100, yearToDate: 60, remaining: 30 }).pass, false);
  assert.equal(checkSegmentsToEnterprise({ enterprise: 100, segments: [60, 50], reconcilingItems: -10 }).pass, true);
  assert.equal(checkSegmentsToEnterprise({ enterprise: 100, segments: [60, 50], reconcilingItems: 0 }).pass, false);
});
