import fs from "node:fs/promises";
import { join } from "node:path";

export async function createTriagePi(root: string, outputs: string[]) {
  const script = join(root, "pi.mjs");
  // Local child exercises the actual supervisor and records its launch boundary.
  await fs.writeFile(
    script,
    `import fs from 'node:fs';\nconst root=${JSON.stringify(root)};\nfs.appendFileSync(root+'/launches', JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2),agentDir:process.env.PI_CODING_AGENT_DIR})+'\\n');\nconst outputs=${JSON.stringify(outputs)};\nconst count=fs.readFileSync(root+'/launches','utf8').trim().split('\\n').length;\nconsole.log(outputs[count-1]);`,
  );
  return { command: process.execPath, argsPrefix: [script] };
}

/** A Pi child that records its launch, then waits until it is killed. */
export async function createHangingPi(root: string) {
  const script = join(root, "hanging-pi.mjs");
  await fs.writeFile(
    script,
    `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(join(root, "launches"))}, 'hang\\n');\nsetInterval(() => {}, 1000);`,
  );
  return { command: process.execPath, argsPrefix: [script] };
}

/** Resolves once a scripted Pi child under `root` has started. */
export async function waitForLaunch(root: string, limitMs = 10_000) {
  const deadline = Date.now() + limitMs;
  for (;;) {
    if (Date.now() > deadline) throw new Error("No Pi child started.");
    try {
      await fs.stat(join(root, "launches"));
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}
