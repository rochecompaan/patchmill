import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(join(repoRoot, path), "utf8")) as T;
}

test("release-please manifest starts from the package version", () => {
  const packageJson = readJson<{ version: string }>("package.json");
  const manifest = readJson<Record<string, string>>(
    ".release-please-manifest.json",
  );

  assert.equal(manifest["."], packageJson.version);
});

test("release-please config manages the root node package and Nix version", () => {
  const config = readJson<{
    packages?: Record<
      string,
      {
        "release-type"?: string;
        "package-name"?: string;
        "include-component-in-tag"?: boolean;
        "extra-files"?: Array<{
          type?: string;
          path?: string;
          jsonpath?: string;
        }>;
      }
    >;
  }>("release-please-config.json");

  assert.deepEqual(config.packages?.["."], {
    "release-type": "node",
    "package-name": "patchmill",
    "include-component-in-tag": false,
    "extra-files": [
      { type: "generic", path: "nix/package.nix" },
      {
        type: "json",
        path: ".patchmill/skills/patchmill-skill-pack.json",
        jsonpath: "$.sources.patchmill",
      },
      {
        type: "json",
        path: ".patchmill/workflow-scripts/patchmill-workflow-scripts.json",
        jsonpath: "$.sources.patchmill",
      },
    ],
  });
});

const skillPackMetadataPath = ".patchmill/skills/patchmill-skill-pack.json";

test(
  "skill-pack metadata records the released Patchmill version",
  {
    // The Nix package source excludes .patchmill/; the checkout CI job runs it.
    skip: existsSync(join(repoRoot, skillPackMetadataPath))
      ? false
      : "skill-pack metadata is not part of this source tree",
  },
  () => {
    const packageJson = readJson<{ version: string }>("package.json");
    const metadata = readJson<{ sources?: { patchmill?: string } }>(
      skillPackMetadataPath,
    );

    assert.equal(metadata.sources?.patchmill, packageJson.version);
  },
);

test("Nix package version is marked for release-please updates", () => {
  const packageJson = readJson<{ version: string }>("package.json");
  const nixPackage = readFileSync(join(repoRoot, "nix/package.nix"), "utf8");

  assert.match(
    nixPackage,
    new RegExp(
      `version = "${packageJson.version}"; # x-release-please-version`,
      "u",
    ),
  );
});

test("release workflow opens release PRs and publishes created releases", () => {
  const workflow = readFileSync(
    join(repoRoot, ".github/workflows/release-please.yml"),
    "utf8",
  );

  assert.match(workflow, /googleapis\/release-please-action@v4/u);
  assert.match(workflow, /contents: write/u);
  assert.match(workflow, /pull-requests: write/u);
  assert.match(workflow, /id-token: write/u);
  assert.match(
    workflow,
    /if: \$\{\{ steps\.release\.outputs\.release_created \}\}/u,
  );
  assert.match(workflow, /npm publish --provenance --access public/u);
});

test("release workflow formats and updates Nix hash on release PR updates", () => {
  const releaseWorkflow = readFileSync(
    join(repoRoot, ".github/workflows/release-please.yml"),
    "utf8",
  );
  const updateScript = readFileSync(
    join(repoRoot, "scripts/update-npm-deps-hash.sh"),
    "utf8",
  );

  assert.equal(
    existsSync(join(repoRoot, ".github/workflows/update-release-nix-hash.yml")),
    false,
  );
  assert.match(
    releaseWorkflow,
    /steps\.release\.outputs\.prs_created == 'true'/u,
  );
  assert.match(releaseWorkflow, /JSON\.parse\(process\.env\.RELEASE_PR\)/u);
  assert.match(releaseWorkflow, /headBranchName/u);
  assert.match(releaseWorkflow, /actions\/checkout@v4/u);
  assert.match(releaseWorkflow, /node-version: 24/u);
  assert.match(releaseWorkflow, /npm ci/u);
  assert.match(releaseWorkflow, /npx prettier --write/u);
  assert.match(releaseWorkflow, /npm-shrinkwrap\.json/u);
  assert.match(releaseWorkflow, /package-lock\.json/u);
  assert.match(releaseWorkflow, /package\.json/u);
  assert.equal(
    releaseWorkflow.includes(
      "package.json .release-please-manifest.json nix/package.nix",
    ),
    false,
  );
  assert.match(releaseWorkflow, /cachix\/install-nix-action@v31/u);
  assert.match(releaseWorkflow, /scripts\/update-npm-deps-hash\.sh/u);
  assert.match(releaseWorkflow, /release_files=\(/u);
  assert.match(releaseWorkflow, /nix\/package\.nix/u);
  assert.match(releaseWorkflow, /npm-shrinkwrap\.json/u);
  assert.match(releaseWorkflow, /package-lock\.json/u);
  assert.match(releaseWorkflow, /git add "\$\{release_files\[@\]\}"/u);
  assert.match(
    releaseWorkflow,
    /git commit -m "chore\(release\): update generated files"/u,
  );
  assert.match(releaseWorkflow, /git push origin "HEAD:\$\{HEAD_REF\}"/u);

  assert.match(updateScript, /nix build --print-build-logs "\$build_target"/u);
  assert.match(updateScript, /got_hash=/u);
  assert.equal(
    updateScript.includes(
      String.raw`r'npmDepsHash = (?:lib\.fakeHash|"sha256-[^"]+");'`,
    ),
    true,
  );
  assert.match(updateScript, /set_npm_deps_hash lib\.fakeHash/u);
});

test("CI checks Nix npm dependency hash on main pushes", () => {
  const workflow = readFileSync(
    join(repoRoot, ".github/workflows/ci.yml"),
    "utf8",
  );

  assert.match(workflow, /push:\n {4}branches:\n {6}- main/u);
  assert.match(workflow, /scripts\/update-npm-deps-hash\.sh/u);
  assert.match(workflow, /git diff --exit-code -- nix\/package\.nix/u);
});
