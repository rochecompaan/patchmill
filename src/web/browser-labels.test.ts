import assert from "node:assert/strict";
import { test } from "node:test";
import { labelInk } from "../../web/labels.js";

test("labelInk picks white from a contrast of 4.5:1, and black below it", () => {
  assert.equal(labelInk("#000000"), "#ffffff");
  assert.equal(labelInk("#ffffff"), "#000000");
  assert.equal(labelInk("#767676"), "#ffffff"); // 4.54:1
  assert.equal(labelInk("#777777"), "#000000"); // 4.48:1
  assert.equal(labelInk("#fbca04"), "#000000");
});
