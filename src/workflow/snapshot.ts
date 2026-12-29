import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { CommandFailedError, type CommandRunner } from "../process/command.ts";
import {
  NAME,
  parseWorkflow,
  WorkflowDefinitionError,
  type WorkflowDefinition,
} from "./definition.ts";

/** The files that one run uses, copied from one commit of the base branch. */
export type Snapshot = {
  commit: string;
  digest: string;
  definition: WorkflowDefinition;
  workflowDir: string;
  /** The Shared scripts of the forge. The folder can be missing. */
  scriptsDir: string;
};

const WORKFLOWS = ".patchmill/workflows";
const SHARED_SCRIPTS = ".patchmill/workflow-scripts";
const FILE = "workflow.yaml";

const definitionPath = (workflow: string) => `${WORKFLOWS}/${workflow}/${FILE}`;

export async function takeSnapshot(input: {
  runner: CommandRunner;
  repoRoot: string;
  base: string;
  workflow: string;
  host: string;
  dir: string;
}): Promise<Snapshot> {
  const { repoRoot, base, workflow, dir } = input;
  if (!NAME.test(workflow))
    throw new Error(`"${workflow}" is not a workflow name`);
  // Workflow files use $PATCHMILL_WORKFLOW without quotes.
  if (/[\s*?[]/.test(dir))
    throw new Error(
      `The run folder has a space or a shell pattern character in its path: ${dir}`,
    );
  const run = async (command: string, args: string[]) => {
    const result = await input.runner(command, args, { cwd: repoRoot });
    if (result.code !== 0) throw new CommandFailedError(command, args, result);
    return result.stdout;
  };
  const ref = `refs/remotes/origin/${base}`;
  await run("git", [
    "fetch",
    "--no-tags",
    "origin",
    `+refs/heads/${base}:${ref}`,
  ]);
  const commit = (
    await run("git", ["rev-parse", "--verify", `${ref}^{commit}`])
  ).trim();
  const entries = (
    await run("git", [
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      commit,
      "--",
      `${WORKFLOWS}/${workflow}/`,
      `${SHARED_SCRIPTS}/`,
    ])
  )
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [meta, path] = [
        entry.slice(0, entry.indexOf("\t")),
        entry.slice(entry.indexOf("\t") + 1),
      ];
      const [mode, , object] = meta.split(" ") as [string, string, string];
      return { mode, object, path };
    });
  if (!entries.some((entry) => entry.path === definitionPath(workflow)))
    throw new Error(
      `No workflow "${workflow}": ${definitionPath(workflow)} is not in commit ${commit} of ${base}`,
    );
  for (const entry of entries)
    if (entry.mode !== "100644" && entry.mode !== "100755")
      throw new Error(
        `${entry.path}: a workflow can only have regular files, not links or submodules`,
      );

  const temporary = `${dir}.${randomUUID()}.tmp`;
  try {
    for (const { path, object, mode } of entries) {
      const target = join(temporary, localPath(path, workflow));
      await fs.mkdir(dirname(target), { recursive: true });
      // The runner returns text, so Bash writes the exact bytes.
      await run("bash", [
        "-c",
        'git cat-file blob "$1" >"$2"',
        "_",
        object,
        target,
      ]);
      await fs.chmod(target, mode === "100755" ? 0o755 : 0o644);
    }
    const definition = await readDefinition(temporary, workflow, repoRoot);
    const digest = await digestOf(temporary);
    await fs.rename(temporary, dir);
    return { commit, digest, definition, ...folders(dir, input.host) };
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

/** Rejects when the files do not match `digest`, or a skill is missing. */
export async function openSnapshot(input: {
  /** The main checkout, for the skills. */
  repoRoot: string;
  dir: string;
  workflow: string;
  host: string;
  commit: string;
  digest: string;
}): Promise<Snapshot> {
  const { dir, commit, digest } = input;
  await checkDigest(dir, digest);
  return {
    commit,
    digest,
    definition: await readDefinition(dir, input.workflow, input.repoRoot),
    ...folders(dir, input.host),
  };
}

/** Rejects when a copied file is not the one that the run started with. */
export async function checkDigest(dir: string, digest: string): Promise<void> {
  if ((await digestOf(dir)) !== digest)
    throw new Error(
      `The copied workflow files changed since the run started: ${dir}`,
    );
}

function localPath(path: string, workflow: string): string {
  const own = `${WORKFLOWS}/${workflow}/`;
  return path.startsWith(own)
    ? join("workflow", path.slice(own.length))
    : join("scripts", path.slice(SHARED_SCRIPTS.length + 1));
}

function folders(dir: string, host: string) {
  return {
    workflowDir: join(dir, "workflow"),
    scriptsDir: join(dir, "scripts", host),
  };
}

async function readDefinition(
  dir: string,
  workflow: string,
  repoRoot: string,
): Promise<WorkflowDefinition> {
  const file = definitionPath(workflow);
  const definition = parseWorkflow({
    text: await fs.readFile(join(dir, "workflow", FILE), "utf8"),
    file,
    folder: workflow,
  });
  const problems: string[] = [];
  const realRoot = await fs.realpath(repoRoot);
  for (const step of definition.steps) {
    if (step.kind !== "prompt" || step.skill === undefined) continue;
    const field = `${file}: steps.${step.id}.skill`;
    const path = resolve(repoRoot, step.skill);
    // A link inside the checkout can also lead out of it.
    const real = await fs.realpath(path).catch(() => undefined);
    if (
      leaves(repoRoot, path) ||
      (real !== undefined && leaves(realRoot, real))
    )
      problems.push(`${field}: must stay in the checkout`);
    else if (
      !(await fs.stat(path).then(
        (stats) => stats.isDirectory(),
        () => false,
      ))
    )
      problems.push(`${field}: no skill folder "${step.skill}"`);
  }
  if (problems.length > 0) throw new WorkflowDefinitionError(problems);
  return definition;
}

function leaves(root: string, path: string): boolean {
  const inside = relative(root, path);
  return inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
}

/** SHA-256 of each sorted path, mode, and content, each with its length. */
async function digestOf(dir: string): Promise<string> {
  const names = await fs
    .readdir(dir, { recursive: true })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
  const hash = createHash("sha256");
  const add = (part: string | Buffer) => {
    const bytes = Buffer.from(part);
    hash.update(`${bytes.length}:`).update(bytes);
  };
  for (const name of names.sort()) {
    const path = join(dir, name);
    const stats = await fs.lstat(path);
    if (stats.isDirectory()) continue;
    add(name.split(sep).join("/"));
    add((stats.mode & 0o7777).toString(8));
    add(stats.isFile() ? await fs.readFile(path) : "not a regular file");
  }
  return hash.digest("hex");
}
