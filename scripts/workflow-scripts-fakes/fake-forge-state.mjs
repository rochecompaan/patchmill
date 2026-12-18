// Shared state handling for the fake `gh` and `tea` of the Shared script
// tests. The state file holds the issues and pull requests; the calls file
// records each call as one JSON line.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

export function readState() {
  return JSON.parse(readFileSync(process.env.FAKE_FORGE_STATE, "utf8"));
}

export function writeState(state) {
  writeFileSync(process.env.FAKE_FORGE_STATE, JSON.stringify(state, null, 2));
}

export function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

export function record(tool, args, stdin) {
  appendFileSync(
    process.env.FAKE_FORGE_CALLS,
    `${JSON.stringify({ tool, args, ...(stdin === undefined ? {} : { stdin }) })}\n`,
  );
}

/** Exit 1 with `boom` when a failNext pattern matches the call. */
export function failIfAsked(state, args) {
  const text = args.join(" ");
  runHooks(state, text);
  const reply = (state.replyNext ?? []).findIndex((entry) =>
    text.includes(entry.pattern),
  );
  if (reply !== -1) {
    const [entry] = state.replyNext.splice(reply, 1);
    writeState(state);
    process.stdout.write(entry.text);
    process.exit(0);
  }
  const index = (state.failNext ?? []).findIndex((pattern) =>
    text.includes(pattern),
  );
  if (index === -1) return;
  state.failNext.splice(index, 1);
  writeState(state);
  process.stderr.write("boom\n");
  process.exit(1);
}

/**
 * Run each hook whose pattern matches the call, once, as `sh -c <command>`.
 * A test uses a hook to change Git state in the middle of a script run.
 */
function runHooks(state, text) {
  const hooks = state.hooks ?? [];
  const index = hooks.findIndex((hook) => text.includes(hook.pattern));
  if (index === -1) return;
  const [hook] = hooks.splice(index, 1);
  writeState(state);
  execFileSync("sh", ["-c", hook.command], { stdio: ["ignore", 2, 2] });
}

export function unknown(tool, args) {
  process.stderr.write(`unknown call: ${tool} ${args.join(" ")}\n`);
  process.exit(1);
}

export function isMerged(pull) {
  return pull.merged === true || pull.state === "merged";
}

export function isOpen(pull) {
  return pull.state === "open" && !isMerged(pull);
}

export function issueJson(state, number) {
  const issue = state.issues[number];
  if (!issue) {
    process.stderr.write("HTTP 404: Not Found\n");
    process.exit(1);
  }
  return {
    number: Number(number),
    title: issue.title,
    state: issue.state ?? "open",
    labels: (issue.labels ?? []).map((name) => ({ name })),
  };
}

export function findPull(state, number) {
  const pull = state.pulls.find((entry) => entry.number === Number(number));
  if (!pull) {
    process.stderr.write("HTTP 404: Not Found\n");
    process.exit(1);
  }
  return pull;
}

export function createPull(state, fields) {
  const number = Math.max(100, ...state.pulls.map((pull) => pull.number)) + 1;
  const pull = {
    number,
    state: "open",
    merged: false,
    headRepo: state.repo,
    url: `https://forge.example/${state.repo}/pull/${number}`,
    ...fields,
  };
  state.pulls.push(pull);
  return pull;
}

/** Strip `--name value` options from the argument list. */
export function takeOption(args, name) {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const [, value] = args.splice(index, 2);
  return value;
}
