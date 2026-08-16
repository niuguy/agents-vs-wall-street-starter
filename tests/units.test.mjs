import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeFinancialValue,
  parseFinancialNumber,
} from "../src/evidence/units.mjs";

test("currency amounts normalize to the challenge's million-unit convention", () => {
  assert.equal(
    normalizeFinancialValue({ rawValue: "3.9", sourceUnit: "USDbn", targetUnit: "USDm" }),
    3_900,
  );
  assert.equal(
    normalizeFinancialValue({ rawValue: "972.4", sourceUnit: "GBPm", targetUnit: "GBPm" }),
    972.4,
  );
  assert.equal(parseFinancialNumber("(45.6)"), -45.6);
});

test("percentages remain percentage points and basis points convert explicitly", () => {
  assert.equal(normalizeFinancialValue({ rawValue: "4.5", sourceUnit: "%", targetUnit: "%" }), 4.5);
  assert.equal(
    normalizeFinancialValue({ rawValue: "0.045", sourceUnit: "decimal ratio", targetUnit: "%" }),
    4.5,
  );
  assert.equal(normalizeFinancialValue({ rawValue: "50", sourceUnit: "bps", targetUnit: "%" }), 0.5);
});

test("pence per share remain pence unless an explicit pound conversion is requested", () => {
  assert.equal(normalizeFinancialValue({ rawValue: "1.31p", sourceUnit: "GBp", targetUnit: "GBp" }), 1.31);
  assert.equal(
    normalizeFinancialValue({ rawValue: "0.0131", sourceUnit: "GBP / share", targetUnit: "GBp" }),
    1.31,
  );
  assert.throws(
    () => normalizeFinancialValue({ rawValue: "1.31", sourceUnit: "GBp", targetUnit: "GBPm" }),
    /Unsupported unit conversion/,
  );
});
