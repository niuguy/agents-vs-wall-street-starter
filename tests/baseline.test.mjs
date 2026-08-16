import assert from "node:assert/strict";
import test from "node:test";

import { checkBaseline, EXPECTED_BASELINE } from "../scripts/check-baseline.mjs";

test("starter corpus and workbook templates match the declared baseline", async () => {
  const result = await checkBaseline();

  assert.equal(result.companies, 4);
  assert.equal(result.documentCount, EXPECTED_BASELINE.documentCount);
  assert.equal(result.corpusFrozenAt, EXPECTED_BASELINE.corpusFrozenAt);
  assert.deepEqual(result.documentTypes, EXPECTED_BASELINE.documentTypes);
  assert.deepEqual(result.outputFiles, EXPECTED_BASELINE.outputFiles);
});
