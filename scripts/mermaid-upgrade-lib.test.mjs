import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareMermaidVersions,
  readVendoredMermaidVersion,
  renderMermaidPullRequestBody,
  resolveMermaidUpgrade,
  updateNoticesVersion,
} from "./mermaid-upgrade-lib.mjs";

test("compareMermaidVersions orders versions numerically", () => {
  assert.ok(compareMermaidVersions("12.4.1", "12.10.0") < 0);
  assert.ok(compareMermaidVersions("12.10.0", "13.0.0") < 0);
  assert.ok(compareMermaidVersions("13.0.0", "12.4.1") > 0);
  assert.equal(compareMermaidVersions("12.4.1", "12.4.1"), 0);
});

test("readVendoredMermaidVersion reads a stable version", () => {
  assert.equal(readVendoredMermaidVersion({ version: "12.4.1" }), "12.4.1");
  assert.throws(() => readVendoredMermaidVersion({}), /stable/);
});

test("scheduled mode with the latest version has no update", () => {
  assert.deepEqual(
    resolveMermaidUpgrade({
      currentVersion: "12.4.1",
      latestVersion: "12.4.1",
      mode: "scheduled",
      validateOnly: false,
    }),
    { targetVersion: "12.4.1", noUpdate: true, validateOnly: false },
  );
  assert.deepEqual(
    resolveMermaidUpgrade({
      currentVersion: "12.4.1",
      latestVersion: "12.5.0",
      mode: "scheduled",
      validateOnly: false,
    }),
    { targetVersion: "12.5.0", noUpdate: false, validateOnly: false },
  );
});

test("a missing current version is always an update", () => {
  assert.deepEqual(
    resolveMermaidUpgrade({
      currentVersion: null,
      latestVersion: "12.4.1",
      mode: "scheduled",
      validateOnly: false,
    }),
    { targetVersion: "12.4.1", noUpdate: false, validateOnly: false },
  );
});

test("scheduled mode rejects an explicit version", () => {
  assert.throws(
    () =>
      resolveMermaidUpgrade({
        currentVersion: "12.4.1",
        latestVersion: "12.5.0",
        requestedVersion: "12.5.0",
        mode: "scheduled",
        validateOnly: false,
      }),
    { message: "--mermaid-version requires --mode manual" },
  );
});

test("manual mode rejects a prerelease", () => {
  assert.throws(
    () =>
      resolveMermaidUpgrade({
        currentVersion: "12.4.1",
        latestVersion: "12.4.1",
        requestedVersion: "13.0.0-rc.1",
        mode: "manual",
        validateOnly: false,
      }),
    { message: "Mermaid version must be a stable release: 13.0.0-rc.1" },
  );
});

test("manual mode allows an explicit downgrade", () => {
  assert.deepEqual(
    resolveMermaidUpgrade({
      currentVersion: "12.4.1",
      latestVersion: "12.5.0",
      requestedVersion: "12.3.0",
      mode: "manual",
      validateOnly: true,
    }),
    { targetVersion: "12.3.0", noUpdate: false, validateOnly: true },
  );
});

test("the pull request body names versions, notes, and validation", () => {
  const body = renderMermaidPullRequestBody({
    currentVersion: "12.4.1",
    targetVersion: "12.5.0",
    releaseNotesUrl:
      "https://github.com/mermaid-js/mermaid/releases/tag/mermaid%4012.5.0",
    validationCommands: ["npm test", "nix build .#patchmill"],
  });
  for (const text of [
    "12.4.1",
    "12.5.0",
    "https://github.com/mermaid-js/mermaid/releases/tag/mermaid%4012.5.0",
    "`npm test`",
    "`nix build .#patchmill`",
  ]) {
    assert.ok(body.includes(text), text);
  }
});

test("updateNoticesVersion replaces the Mermaid source version", () => {
  const notices =
    "## Mermaid\n\n- Source: `mermaid@12.4.1` from the npm registry\n- License: MIT\n";
  assert.equal(
    updateNoticesVersion(notices, "12.5.0"),
    "## Mermaid\n\n- Source: `mermaid@12.5.0` from the npm registry\n- License: MIT\n",
  );
  assert.throws(
    () => updateNoticesVersion("## Other\n", "12.5.0"),
    /Mermaid Source line/,
  );
});
