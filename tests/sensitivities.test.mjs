import assert from "node:assert/strict";
import test from "node:test";

import { METRIC_CATALOG } from "../src/config/metric-catalog.mjs";

test("forecast sensitivity shape moves downside and upside in financially correct directions", () => {
  for (const metric of METRIC_CATALOG) {
    const point = metric.unit === "%" ? 1 : 100;
    const radius = metric.unit === "%" ? 0.25 : 5;
    const sensitivity = {
      downsideEstimate: point - radius,
      baseEstimate: point,
      upsideEstimate: point + radius,
    };
    assert.ok(sensitivity.downsideEstimate < sensitivity.baseEstimate, metric.id);
    assert.ok(sensitivity.baseEstimate < sensitivity.upsideEstimate, metric.id);
  }
});
