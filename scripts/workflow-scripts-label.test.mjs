import assert from "node:assert/strict";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOSTS, createScriptFixture } from "./workflow-scripts-fixture.mjs";

for (const host of HOSTS) {
  test(`${host}/has-label exits 0 for a label in another letter case`, async () => {
    const fixture = createScriptFixture({ host, labels: ["Spec-Explainer"] });
    const result = await fixture.run("has-label", ["spec-explainer"]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "");
  });

  test(`${host}/has-label exits 1 for a missing label`, async () => {
    const fixture = createScriptFixture({ host, labels: ["bug"] });
    const result = await fixture.run("has-label", ["spec-explainer"]);
    assert.equal(result.code, 1, result.stderr);
    assert.equal(result.stdout, "");
  });

  test(`${host}/has-label exits 2 for an empty label`, async () => {
    const fixture = createScriptFixture({ host });
    const result = await fixture.run("has-label", [""]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /Usage: has-label <label>/);
    assert.deepEqual(fixture.calls(), []);
  });

  test(`${host}/has-label exits 2 when PATCHMILL_ISSUE is missing`, async () => {
    const fixture = createScriptFixture({ host });
    const result = await fixture.run("has-label", ["bug"], {
      env: { PATCHMILL_ISSUE: undefined },
    });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /PATCHMILL_ISSUE/);
  });

  test(`${host}/has-label exits 2 when PATCHMILL_HOST names the other forge`, async () => {
    const fixture = createScriptFixture({ host });
    const other = HOSTS.find((name) => name !== host);
    const result = await fixture.run("has-label", ["bug"], {
      env: { PATCHMILL_HOST: other },
    });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /PATCHMILL_HOST/);
    assert.deepEqual(fixture.calls(), []);
  });

  test(`${host}/has-label exits 2 when the forge call fails`, async () => {
    const fixture = createScriptFixture({ host, labels: ["bug"] });
    fixture.failNext("issues/7");
    const result = await fixture.run("has-label", ["bug"]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /boom/);
    assert.equal(result.stdout, "");
  });
}

test("forgejo-tea/has-label passes the tea login", async () => {
  const fixture = createScriptFixture({ host: "forgejo-tea", labels: ["bug"] });
  fixture.update((state) => (state.teaLogin = "bot"));
  const result = await fixture.run("has-label", ["bug"], {
    env: { PATCHMILL_TEA_LOGIN: "bot" },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(fixture.calls()[0].args.includes("--login"));
});

test("has-label removes its temporary files under a TMPDIR with an apostrophe (R1-8)", async () => {
  const fixture = createScriptFixture({ host: "github-gh", labels: ["bug"] });
  const tmp = join(fixture.root, "..", "it's tmp");
  mkdirSync(tmp);
  const result = await fixture.run("has-label", ["bug"], {
    env: { TMPDIR: tmp },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(readdirSync(tmp), []);
});
