import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBillNumber } from "./sop.js";

test("checkBillNumber: 2 capitals + 5 digits with an even digit sum", () => {
  assert.equal(checkBillNumber("CC24680").valid, true); // sum 20
  assert.equal(checkBillNumber("AB00000").valid, true); // sum 0
  assert.equal(checkBillNumber("  XY11222 ").valid, true); // sum 8, whitespace trimmed
  assert.equal(checkBillNumber("AB12345").valid, false); // sum 15, odd
  assert.equal(checkBillNumber("ab24680").valid, false); // lowercase
  assert.equal(checkBillNumber("A124680").valid, false); // one letter
  assert.equal(checkBillNumber("CC2468").valid, false); // 4 digits
  assert.equal(checkBillNumber("CC246800").valid, false); // 6 digits
  assert.equal(checkBillNumber("CC24A80").valid, false); // letter in digits
  assert.equal(checkBillNumber("").valid, false);
});
