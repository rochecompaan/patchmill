import assert from "node:assert/strict";
import { test } from "node:test";
import { labelColors } from "./label-colors.ts";

test("labelColors keeps valid colours and drops the rest", () => {
  const { labelColors: colors } = labelColors([
    { name: "bug", color: "D73A4A" },
    { name: "Bug", color: "#0e8a16" },
    { name: "short", color: "fff" },
    { name: "css", color: "red;x" },
    { name: "none" },
    { name: "null", color: null },
    { name: "__proto__", color: "ffffff" },
  ]);
  assert.deepEqual(Object.entries(colors!), [
    ["bug", "#d73a4a"],
    ["Bug", "#0e8a16"],
    ["__proto__", "#ffffff"],
  ]);
  assert.deepEqual(labelColors([{ name: "none" }]), {});
});
