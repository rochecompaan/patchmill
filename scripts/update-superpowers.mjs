#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repairMissingLockfileIntegrities } from "./lockfile-integrity.mjs";
import { assertSkillPackInSync } from "./skill-pack-lib.mjs";
import {
  SUPERPOWERS_PACKAGE,
  assertLockfilesMatchSuperpowersTarget,
  fetchReleasePackageVersion,
  fetchStableReleases,
  getCurrentSuperpowersVersion,
  resolveSuperpowersUpgrade,
  tarballUrlForVersion,
} from "./superpowers-upgrade-lib.mjs";
import {
  changedTrackedFiles,
  restoreTrackedPaths,
  snapshotTrackedPaths,
} from "./tracked-files.mjs";

const defaultRootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const trackedRoots = [
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "nix/package.nix",
  "THIRD_PARTY_NOTICES.md",
  ".patchmill/skills",
  ".patchmill/workflow-scripts",
];
// Run `patchmill skills update` so files dropped upstream are removed too.
const skillsCommandPath = "src/cli/commands/skills/main.ts";
const installerModule = `import { main } from "./${skillsCommandPath}"; process.exitCode = await main(["update"], { repoRoot: process.cwd(), packageRoot: process.cwd() });`;
export const validationCommands = [
  "npm ci",
  `node --input-type=module -e '${installerModule}'`,
  "node --test src/cli/commands/init/skill-installer.test.ts src/pi/pi-subagents-dependency-contract.test.ts",
  "npm test",
  "node scripts/smoke-packed-artifact.mjs",
  "npm run lint",
  "scripts/update-npm-deps-hash.sh",
  "nix build .#patchmill --print-build-logs",
];

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function summaryPathFromArgs(args) {
  for (let index = args.length - 2; index >= 0; index -= 1)
    if (
      args[index] === "--summary-json" &&
      args[index + 1] &&
      !args[index + 1].startsWith("--")
    )
      return args[index + 1];
}
function parseArgs(args) {
  const options = {
    mode: "scheduled",
    validateOnly: false,
    skipNixHash: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const value = () => {
      index += 1;
      if (!args[index]) throw new Error(`${argument} requires a value`);
      return args[index];
    };
    if (argument === "--mode") options.mode = value();
    else if (argument === "--superpowers-version")
      options.superpowersVersion = value();
    else if (argument === "--summary-json") options.summaryJson = value();
    else if (argument === "--validate-only") options.validateOnly = true;
    else if (argument === "--skip-nix-hash") options.skipNixHash = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!["scheduled", "manual"].includes(options.mode))
    throw new Error(
      `--mode must be scheduled or manual; found ${options.mode}`,
    );
  return options;
}
async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}
async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}
export function commandEnvironment(environment = process.env) {
  const sanitized = { ...environment };
  delete sanitized.GITHUB_TOKEN;
  delete sanitized.GH_TOKEN;
  return sanitized;
}

async function defaultRunCommand(command, args, rootDir) {
  console.log(`$ ${[command, ...args].join(" ")}`);
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: rootDir,
      env: commandEnvironment(),
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Command failed: ${command} ${args.join(" ")}`)),
    );
  });
}
const superpowersWrappersHeadingPattern =
  /^## Superpowers skill wrappers\r?\n/gmu;
const nextSectionHeadingPattern = /^## /mu;
const superpowersWrappersSourcePattern =
  /^- Source: <https:\/\/github\.com\/obra\/superpowers\/tree\/v([^/]+)\/skills>$/gmu;

function superpowersWrappersSourceLine(version) {
  return `- Source: <https://github.com/obra/superpowers/tree/v${version}/skills>`;
}
function locateSuperpowersWrappersSection(notices) {
  const matches = [...notices.matchAll(superpowersWrappersHeadingPattern)];
  if (matches.length !== 1)
    throw new Error(
      `THIRD_PARTY_NOTICES.md: expected 1 "## Superpowers skill wrappers" section; found ${matches.length}`,
    );
  const start = matches[0].index;
  const bodyStart = start + matches[0][0].length;
  const nextHeading = nextSectionHeadingPattern.exec(notices.slice(bodyStart));
  const end = nextHeading ? bodyStart + nextHeading.index : notices.length;
  return { start, end, section: notices.slice(start, end) };
}
function assertSuperpowersWrappersNotice(notices, expectedVersion) {
  const { section } = locateSuperpowersWrappersSection(notices);
  const matches = [...section.matchAll(superpowersWrappersSourcePattern)];
  const expectedLine = superpowersWrappersSourceLine(expectedVersion);
  if (matches.length !== 1 || matches[0][1] !== expectedVersion)
    throw new Error(
      `THIRD_PARTY_NOTICES.md "## Superpowers skill wrappers" must contain exactly one ${expectedLine}`,
    );
}
function updateSuperpowersWrappersNotice(
  notices,
  currentVersion,
  targetVersion,
) {
  const { start, end, section } = locateSuperpowersWrappersSection(notices);
  const matches = [...section.matchAll(superpowersWrappersSourcePattern)];
  const currentLine = superpowersWrappersSourceLine(currentVersion);
  if (matches.length !== 1 || matches[0][1] !== currentVersion)
    throw new Error(
      `THIRD_PARTY_NOTICES.md "## Superpowers skill wrappers": expected 1 reference to ${currentLine}; found ${matches.length}`,
    );
  const match = matches[0];
  const updatedSection = `${section.slice(0, match.index)}${superpowersWrappersSourceLine(targetVersion)}${section.slice(match.index + match[0].length)}`;
  return `${notices.slice(0, start)}${updatedSection}${notices.slice(end)}`;
}
async function assertSynchronizedRepository(rootDir, expectedVersion) {
  const [packageJson, packageLock, shrinkwrap, notices, metadata] =
    await Promise.all([
      readJson(join(rootDir, "package.json")),
      readJson(join(rootDir, "package-lock.json")),
      readJson(join(rootDir, "npm-shrinkwrap.json")),
      readFile(join(rootDir, "THIRD_PARTY_NOTICES.md"), "utf8"),
      readJson(join(rootDir, ".patchmill/skills/patchmill-skill-pack.json")),
    ]);
  assertLockfilesMatchSuperpowersTarget({
    packageJson,
    packageLock,
    shrinkwrap,
    targetVersion: expectedVersion,
  });
  assertSuperpowersWrappersNotice(notices, expectedVersion);
  if (metadata.sources?.superpowers !== expectedVersion)
    throw new Error(
      `Skill manifest source superpowers must match installed version ${metadata.sources?.superpowers} and target ${expectedVersion}`,
    );
  await assertSkillPackInSync(rootDir);
}
async function regenerateLockfiles(rootDir, runCommand) {
  await runCommand(
    "npm",
    ["install", "--package-lock-only", "--ignore-scripts"],
    rootDir,
  );
  const shrinkwrapPath = join(rootDir, "npm-shrinkwrap.json");
  const updatedShrinkwrap = await readFile(shrinkwrapPath);
  await rm(shrinkwrapPath);
  try {
    await runCommand(
      "npm",
      ["install", "--package-lock-only", "--ignore-scripts"],
      rootDir,
    );
  } finally {
    await writeFile(shrinkwrapPath, updatedShrinkwrap);
  }
  const [packageLock, shrinkwrap] = await Promise.all([
    readJson(join(rootDir, "package-lock.json")),
    readJson(shrinkwrapPath),
  ]);
  await repairMissingLockfileIntegrities([
    { label: "package-lock.json", lockfile: packageLock },
    { label: "npm-shrinkwrap.json", lockfile: shrinkwrap },
  ]);
  await Promise.all([
    writeJson(join(rootDir, "package-lock.json"), packageLock),
    writeJson(shrinkwrapPath, shrinkwrap),
  ]);
}
async function writeSummary(options, summary) {
  if (options.summaryJson) {
    await mkdir(dirname(options.summaryJson), { recursive: true });
    await writeJson(options.summaryJson, summary);
  }
}

export async function runSuperpowersUpgrade(args, dependencies = {}) {
  const rootDir = dependencies.rootDir ?? defaultRootDir;
  const runCommand = dependencies.runCommand ?? defaultRunCommand;
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const snapshotPaths =
    dependencies.snapshotTrackedPaths ?? snapshotTrackedPaths;
  const restorePaths = dependencies.restoreTrackedPaths ?? restoreTrackedPaths;
  let options = { summaryJson: summaryPathFromArgs(args), validateOnly: false };
  const summary = {
    currentVersion: undefined,
    targetVersion: undefined,
    targetTag: undefined,
    noUpdate: false,
    validateOnly: false,
    releases: [],
    changedFiles: [],
    validationCommands: [...validationCommands],
  };
  let snapshot;
  try {
    options = { ...options, ...parseArgs(args) };
    summary.validateOnly = options.validateOnly;
    const packageJson = await readJson(join(rootDir, "package.json"));
    const currentVersion = getCurrentSuperpowersVersion(packageJson);
    summary.currentVersion = currentVersion;
    const releases = await fetchStableReleases({
      fetchImpl,
      token: dependencies.token ?? process.env.GITHUB_TOKEN,
    });
    const resolution = resolveSuperpowersUpgrade({
      currentVersion,
      requestedVersion: options.superpowersVersion,
      releases,
    });
    Object.assign(summary, resolution);
    const packageVersion = await fetchReleasePackageVersion({
      fetchImpl,
      token: dependencies.token ?? process.env.GITHUB_TOKEN,
      tag: resolution.targetTag,
    });
    if (packageVersion !== resolution.targetVersion)
      throw new Error(
        `Release package version ${packageVersion} does not match tag ${resolution.targetTag}`,
      );
    if (options.validateOnly || resolution.noUpdate) {
      await assertSynchronizedRepository(rootDir, currentVersion);
      await writeSummary(options, summary);
      return summary;
    }
    snapshot = await snapshotPaths(rootDir, trackedRoots);
    try {
      packageJson.dependencies[SUPERPOWERS_PACKAGE] = tarballUrlForVersion(
        resolution.targetVersion,
      );
      await writeJson(join(rootDir, "package.json"), packageJson);
      const noticePath = join(rootDir, "THIRD_PARTY_NOTICES.md");
      await writeFile(
        noticePath,
        updateSuperpowersWrappersNotice(
          await readFile(noticePath, "utf8"),
          currentVersion,
          resolution.targetVersion,
        ),
      );
      await regenerateLockfiles(rootDir, runCommand);
      const changedPackageJson = await readJson(join(rootDir, "package.json"));
      const packageLock = await readJson(join(rootDir, "package-lock.json"));
      const shrinkwrap = await readJson(join(rootDir, "npm-shrinkwrap.json"));
      assertLockfilesMatchSuperpowersTarget({
        packageJson: changedPackageJson,
        packageLock,
        shrinkwrap,
        targetVersion: resolution.targetVersion,
      });
      await runCommand("npm", ["ci"], rootDir);
      await runCommand(
        "node",
        ["--input-type=module", "-e", installerModule],
        rootDir,
      );
      if (!options.skipNixHash)
        await runCommand("scripts/update-npm-deps-hash.sh", [], rootDir);
      await assertSynchronizedRepository(rootDir, resolution.targetVersion);
      summary.changedFiles = changedTrackedFiles(
        snapshot,
        await snapshotPaths(rootDir, trackedRoots),
      );
      await writeSummary(options, summary);
    } catch (error) {
      try {
        await restorePaths(rootDir, trackedRoots, snapshot);
      } catch (restoreError) {
        console.error(
          `Unable to restore tracked files: ${errorMessage(restoreError)}`,
        );
      }
      summary.changedFiles = [];
      throw error;
    }
    return summary;
  } catch (error) {
    summary.error = errorMessage(error);
    summary.changedFiles = [];
    try {
      await writeSummary(options, summary);
    } catch (summaryError) {
      console.error(
        `Unable to write failure summary: ${errorMessage(summaryError)}`,
      );
    }
    throw error;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  runSuperpowersUpgrade(process.argv.slice(2)).catch((error) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
