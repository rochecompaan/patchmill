import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "../config/config.ts";
import { controlPlaneUrl, DEFAULT_CONTROL_PLANE_URL } from "./url.ts";

const config = (url?: string) =>
  parseConfig({
    workflow: { stateTracking: "control-plane" },
    ...(url ? { controlPlane: { url } } : {}),
  });

test("the environment URL wins over the config URL", () => {
  assert.equal(
    controlPlaneUrl(config("http://a.example:1"), {
      PATCHMILL_CONTROL_PLANE_URL: "http://b.example:2",
    }),
    "http://b.example:2",
  );
});

test("the config URL wins over the default", () => {
  assert.equal(
    controlPlaneUrl(config("http://a.example:1"), {}),
    "http://a.example:1",
  );
  assert.equal(controlPlaneUrl(config(), {}), DEFAULT_CONTROL_PLANE_URL);
  assert.equal(DEFAULT_CONTROL_PLANE_URL, "http://127.0.0.1:4281");
});

test("an invalid environment URL names the variable", () => {
  assert.throws(
    () =>
      controlPlaneUrl(config(), {
        PATCHMILL_CONTROL_PLANE_URL: "http://u:p@x.example",
      }),
    /PATCHMILL_CONTROL_PLANE_URL/,
  );
});
