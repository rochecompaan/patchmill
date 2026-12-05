#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  MERMAID_PACKAGE,
  mermaidReleaseNotesUrl,
  readVendoredMermaidVersion,
  resolveMermaidUpgrade,
  updateNoticesVersion,
} from "./mermaid-upgrade-lib.mjs";

const execFileAsync = promisify(execFile);
const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const vendorDir = join(rootDir, "vendor", "mermaid");
const sourceJsonPath = join(vendorDir, "source.json");
const noticesPath = join(rootDir, "THIRD_PARTY_NOTICES.md");
const validationCommands = [
  "npm test",
  "npm run lint",
  "npm run test:web",
  "node scripts/smoke-packed-artifact.mjs",
  "nix build .#patchmill --print-build-logs",
  "node scripts/smoke-serve.mjs -- ./result/bin/patchmill",
];

function parseArgs(args) {
  const options = { mode: "scheduled", validateOnly: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const value = () => {
      index += 1;
      if (!args[index]) throw new Error(`${argument} requires a value`);
      return args[index];
    };
    switch (argument) {
      case "--mode":
        options.mode = value();
        break;
      case "--mermaid-version":
        options.mermaidVersion = value();
        break;
      case "--summary-json":
        options.summaryJson = value();
        break;
      case "--validate-only":
        options.validateOnly = true;
        break;
      default:
        throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

async function npm(args, cwd = rootDir) {
  console.log(`$ npm ${args.join(" ")}`);
  const { stdout } = await execFileAsync("npm", args, {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

async function readCurrentVersion() {
  try {
    return readVendoredMermaidVersion(
      JSON.parse(await readFile(sourceJsonPath, "utf8")),
    );
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The license of an installed package: the lockfile field, or else the
 * first line of its license file (some packages declare no license field).
 */
async function packageLicense(work, path, entry) {
  if (typeof entry.license === "string") return entry.license;
  for (const file of ["LICENSE", "license", "LICENSE.md", "license.md"]) {
    try {
      const text = await readFile(join(work, path, file), "utf8");
      const heading = text.trim().split("\n")[0]?.trim();
      if (heading) return `Not declared; ${file} says "${heading}"`;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return "Not declared";
}

/** One row per installed package except Mermaid, sorted by name. */
async function dependencyLicenses(work, lock) {
  const rows = new Map();
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path.startsWith("node_modules/")) continue;
    const name = path.slice(path.lastIndexOf("node_modules/") + 13);
    if (name === MERMAID_PACKAGE) continue;
    rows.set(`${name}@${entry.version}`, {
      name,
      version: entry.version,
      license: await packageLicense(work, path, entry),
    });
  }
  return [...rows.values()].sort(
    (a, b) =>
      a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

function renderDependencyLicenses(version, rows) {
  const table = rows
    .map((row) => `| \`${row.name}\` | ${row.version} | ${row.license} |`)
    .join("\n");
  return `# Mermaid bundled dependency licenses

\`vendor/mermaid/mermaid.min.js\` bundles code from the packages that npm
installs with \`mermaid@${version}\`. This file lists each package with the
license from its npm metadata. \`scripts/update-mermaid.mjs\` writes this file.

| Package | Version | License |
| ------- | ------- | ------- |
${table}
`;
}

async function vendorMermaid(version) {
  const work = await mkdtemp(join(tmpdir(), "patchmill-mermaid-"));
  try {
    await writeFile(
      join(work, "package.json"),
      `${JSON.stringify({ name: "mermaid-vendor", private: true })}\n`,
    );
    await npm(
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--save-exact",
        `${MERMAID_PACKAGE}@${version}`,
      ],
      work,
    );
    const lock = JSON.parse(
      await readFile(join(work, "package-lock.json"), "utf8"),
    );
    const installed = lock.packages?.[`node_modules/${MERMAID_PACKAGE}`];
    if (installed?.version !== version) {
      throw new Error(
        `Installed ${MERMAID_PACKAGE} ${installed?.version} instead of ${version}`,
      );
    }
    const integrity = await npm([
      "view",
      `${MERMAID_PACKAGE}@${version}`,
      "dist.integrity",
    ]);
    if (installed.integrity !== integrity) {
      throw new Error(
        `Tarball integrity mismatch: lockfile ${installed.integrity}, registry ${integrity}`,
      );
    }
    const packageDir = join(work, "node_modules", MERMAID_PACKAGE);
    const bundle = await readFile(join(packageDir, "dist", "mermaid.min.js"));
    // The serve route inlines the bundle into an HTML page, so a literal
    // script tag would end or open an element there (see src/web/mermaid-frame.ts).
    if (/<script/iu.test(bundle.toString("utf8"))) {
      throw new Error(
        "dist/mermaid.min.js contains <script and cannot be inlined",
      );
    }
    await mkdir(vendorDir, { recursive: true });
    await writeFile(join(vendorDir, "mermaid.min.js"), bundle);
    await copyFile(join(packageDir, "LICENSE"), join(vendorDir, "LICENSE"));
    const source = {
      version,
      tarball: installed.resolved,
      integrity,
      sha256: createHash("sha256").update(bundle).digest("hex"),
    };
    await writeFile(sourceJsonPath, `${JSON.stringify(source, null, 2)}\n`);
    await writeFile(
      join(vendorDir, "DEPENDENCY-LICENSES.md"),
      renderDependencyLicenses(version, await dependencyLicenses(work, lock)),
    );
    const notices = await readFile(noticesPath, "utf8");
    await writeFile(noticesPath, updateNoticesVersion(notices, version));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const summary = {
    currentVersion: null,
    targetVersion: undefined,
    noUpdate: false,
    validateOnly: options.validateOnly,
    releaseNotesUrl: undefined,
    validationCommands,
  };
  try {
    summary.currentVersion = await readCurrentVersion();
    const latestVersion =
      options.mermaidVersion === undefined
        ? await npm(["view", `${MERMAID_PACKAGE}@latest`, "version"])
        : undefined;
    const resolved = resolveMermaidUpgrade({
      currentVersion: summary.currentVersion,
      latestVersion,
      requestedVersion: options.mermaidVersion,
      mode: options.mode,
      validateOnly: options.validateOnly,
    });
    Object.assign(summary, resolved);
    summary.releaseNotesUrl = mermaidReleaseNotesUrl(resolved.targetVersion);
    console.log(`Current Mermaid version: ${summary.currentVersion ?? "none"}`);
    console.log(`Selected Mermaid target: ${resolved.targetVersion}`);
    if (resolved.noUpdate) console.log("No Mermaid update available");
    else await vendorMermaid(resolved.targetVersion);
  } catch (error) {
    summary.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    if (options.summaryJson) {
      await mkdir(dirname(options.summaryJson), { recursive: true });
      await writeFile(
        options.summaryJson,
        `${JSON.stringify(summary, null, 2)}\n`,
      );
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
