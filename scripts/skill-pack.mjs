#!/usr/bin/env node
// npm run skills:sync | skills:check — see scripts/skill-pack-lib.mjs.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSkillPackInSync, syncSkillPack } from "./skill-pack-lib.mjs";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

async function main(args) {
  const [command] = args;
  if (args.length !== 1 || !["sync", "check"].includes(command)) {
    console.error("Usage: node scripts/skill-pack.mjs sync|check");
    return 1;
  }
  if (command === "check") {
    await assertSkillPackInSync(rootDir);
    console.log(
      ".patchmill/skills and .patchmill/workflow-scripts are in sync.",
    );
    return 0;
  }
  for (const [dir, { written, unchanged, removed }] of Object.entries(
    await syncSkillPack(rootDir),
  )) {
    if (written === 0 && removed === 0)
      console.log(`${dir} is already in sync.`);
    else {
      console.log(
        `${dir} synced: ${written} written, ${unchanged} unchanged, ${removed} removed.`,
      );
      console.log(`Review git diff -- ${dir}.`);
    }
  }
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
