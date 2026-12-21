// Test fixture for the Shared scripts in workflow-scripts/. It builds a real
// main checkout with a bare origin, and puts a fake `gh` and `tea` first on
// PATH. The fakes read and change a JSON state file and record each call.
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const HOSTS = ["github-gh", "forgejo-tea"];
export const SCRIPT_NAMES = [
  "workspace",
  "has-label",
  "planning-pr-create",
  "pr-ready",
  "pr-check",
  "pr-merged",
  "pr-body-section",
  "cleanup",
];
export const SCRIPTS_DIR = fileURLToPath(
  new URL("../workflow-scripts/", import.meta.url),
);
const FAKES_DIR = fileURLToPath(
  new URL("./workflow-scripts-fakes/", import.meta.url),
);
const REPO = "acme/widgets";

/** Bodies for the closing reference rule, shared by pr-check and planning-pr-create. */
export const CLOSING_REFERENCE_CASES = [
  "Fixes #7",
  "closes acme/widgets#7",
  "RESOLVED #7",
  "Closes ACME/Widgets#7",
  "Fixes\n#7",
  "Fixes\u00a0#7",
  "Fixes\u3000#7",
  "Fixes\u2028#7",
  "Fixes\ufeff#7",
  "Fixes\u0085#7",
  "\u00e9fixes #7",
  "\u017fFixes #7",
  "\u212aFixes #7",
  "clo\u017fes #7",
  "\u212a #7",
  "prefixes #7",
  "Refs #7",
  "Closes #70",
  "Closes other/repo#7",
  "Closes #7.",
  "fix_#7",
  "Fix:#7",
  "Text\n\nFixed  #7\n",
  "",
];

const GIT_ENV = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

function writeExecutable(path, text) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** A write call to the forge: anything that changes forge state. */
export function isWriteCall(call) {
  if (call.tool === "gh")
    return (
      call.args[0] === "pr" &&
      ["edit", "ready", "create"].includes(call.args[1])
    );
  return (
    call.args.includes("PATCH") ||
    call.args.includes("POST") ||
    (call.args[0] === "pulls" && call.args[1] === "create")
  );
}

// Each test file runs in its own process; remove its fixtures when it exits,
// also after a failed setup or test.
const fixtureDirs = [];
process.on("exit", () => {
  for (const dir of fixtureDirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * @param {{ host: string, issue?: number, title?: string, labels?: string[],
 *   pulls?: object[], issueState?: string, catWrapper?: boolean }} options
 */
export function createScriptFixture({
  host,
  issue = 7,
  title = "Ship it",
  labels = [],
  pulls = [],
  issueState = "open",
  catWrapper = false,
}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "patchmill-ws-")));
  fixtureDirs.push(base);
  const origin = join(base, "origin.git");
  const root = join(base, "repo");
  const bin = join(base, "bin");
  const runDir = join(root, ".patchmill", "runs", `issue-${issue}`, "run-1");
  const stateFile = join(base, "forge-state.json");
  const callsFile = join(base, "forge-calls.jsonl");
  mkdirSync(bin);
  const env = {
    ...process.env,
    ...GIT_ENV,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_FORGE_STATE: stateFile,
    FAKE_FORGE_CALLS: callsFile,
    PATCHMILL_ISSUE: String(issue),
    PATCHMILL_RUN_ID: "run-1",
    PATCHMILL_RUN_DIR: runDir,
    PATCHMILL_HOST: host,
    PATCHMILL_REPO: REPO,
    PATCHMILL_BASE: "main",
  };
  for (const name of [
    "PATCHMILL_BRANCH",
    "PATCHMILL_PR",
    "PATCHMILL_WORKTREE_DIR",
    "PATCHMILL_PR_TITLE",
    "PATCHMILL_TEA_LOGIN",
  ])
    delete env[name];

  const git = (args, cwd = root) =>
    execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  execFileSync("git", ["init", "--bare", "-b", "main", origin], { env });
  execFileSync("git", ["init", "-b", "main", root], { env });
  git(["remote", "add", "origin", origin]);
  writeFileSync(join(root, "README.md"), "base\n");
  git(["add", "README.md"]);
  git(["commit", "-m", "base"]);
  git(["push", "-u", "origin", "main"]);
  mkdirSync(runDir, { recursive: true });

  writeFileSync(
    stateFile,
    JSON.stringify({
      repo: REPO,
      issues: { [issue]: { title, labels, state: issueState } },
      pulls: pulls.map((pull) => ({
        headRepo: REPO,
        base: "main",
        url: `https://forge.example/${REPO}/pull/${pull.number}`,
        ...pull,
      })),
      failNext: [],
    }),
  );
  writeFileSync(callsFile, "");
  writeExecutable(
    join(bin, "gh"),
    `#!/bin/sh\nexec node ${join(FAKES_DIR, "fake-gh.mjs")} "$@"\n`,
  );
  writeExecutable(
    join(bin, "tea"),
    `#!/bin/sh\nexec node ${join(FAKES_DIR, "fake-tea.mjs")} "$@"\n`,
  );
  if (catWrapper) {
    const realCat = execFileSync("sh", ["-c", "command -v cat"], {
      encoding: "utf8",
    }).trim();
    const realGrep = execFileSync("sh", ["-c", "command -v grep"], {
      encoding: "utf8",
    }).trim();
    writeExecutable(
      join(bin, "cat"),
      `#!/bin/sh
for arg in "$@"; do
  if [ -f "$arg" ] && ${realGrep} -q FAIL-LOCAL-READ "$arg"; then
    echo "cat: $arg: read failed" >&2
    exit 1
  fi
done
exec ${realCat} "$@"
`,
    );
  }

  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const update = (change) => {
    const next = state();
    change(next);
    writeFileSync(stateFile, JSON.stringify(next));
  };
  const calls = () =>
    readFileSync(callsFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

  /** Run an entry script of this checkout with bash. */
  const run = (name, args = [], options = {}) =>
    new Promise((resolve, reject) => {
      const runEnv = { ...env };
      for (const [key, value] of Object.entries(options.env ?? {})) {
        if (value === undefined) delete runEnv[key];
        else runEnv[key] = value;
      }
      const child = spawn(
        "bash",
        [join(SCRIPTS_DIR, options.host ?? host, name), ...args],
        { cwd: options.cwd ?? root, env: runEnv },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr }));
      child.stdin.on("error", () => {});
      child.stdin.end(options.stdin ?? "");
    });

  return {
    root,
    origin,
    runDir,
    env,
    host,
    issue,
    run,
    git,
    state,
    update,
    calls,
    writes: () => calls().filter(isWriteCall),
    clearCalls: () => writeFileSync(callsFile, ""),
    failNext: (pattern) => update((next) => next.failNext.push(pattern)),
    /** Answer the next matching call with this stdout and exit 0. */
    replyNext: (pattern, text) =>
      update((next) => (next.replyNext ??= []).push({ pattern, text })),
    /** Commit a file on a branch in a worktree or the main checkout. */
    commit(cwd, file, text, message = `change ${file}`) {
      writeFileSync(join(cwd, file), text);
      git(["add", file], cwd);
      git(["commit", "-m", message], cwd);
      return git(["rev-parse", "HEAD"], cwd);
    },
    /** Origin refs as `sha ref` lines. */
    originRefs: () => git(["for-each-ref"], origin),
    worktrees: () => git(["worktree", "list", "--porcelain"]),
    localBranches: () =>
      git(["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"]),
  };
}
