// A fake `gh` for the Shared script tests. It answers only the calls that the
// GitHub scripts make, and exits 1 for anything else.
import {
  createPull,
  failIfAsked,
  findPull,
  isMerged,
  isOpen,
  issueJson,
  readState,
  readStdin,
  record,
  takeOption,
  unknown,
  writeState,
} from "./fake-forge-state.mjs";

const args = process.argv.slice(2);
const state = readState();
const stdinCalls = ["edit", "create"];
const stdin =
  args[0] === "pr" && stdinCalls.includes(args[1]) ? readStdin() : undefined;
record("gh", args, stdin);
if (args.includes("--jq") || args.includes("-q")) unknown("gh", args);
failIfAsked(state, args);

function pullJson(pull) {
  const merged = isMerged(pull);
  return {
    number: pull.number,
    state: isOpen(pull) ? "open" : "closed",
    merged_at: merged ? "2026-12-01T00:00:00Z" : null,
    merge_commit_sha: merged
      ? (pull.mergeCommit ?? null)
      : "1111111111111111111111111111111111111111",
    draft: pull.draft === true,
    title: pull.title ?? "A pull request",
    body: pull.body ?? null,
    head: {
      ref: pull.head,
      repo: pull.headRepo === null ? null : { full_name: pull.headRepo },
    },
    base: { ref: pull.base ?? "main" },
    html_url: pull.url,
  };
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const repoPrefix = `repos/${state.repo}/`;
if (args[0] === "api") {
  const rest = args.slice(1);
  const paginate = rest[0] === "--paginate";
  if (paginate) rest.shift();
  if (rest.length !== 1 || !rest[0].startsWith(repoPrefix)) unknown("gh", args);
  const path = rest[0].slice(repoPrefix.length);
  let match;
  if ((match = /^issues\/(\d+)$/.exec(path)) && !paginate) {
    print(issueJson(state, match[1]));
  } else if ((match = /^pulls\/(\d+)$/.exec(path)) && !paginate) {
    print(pullJson(findPull(state, match[1])));
  } else if (
    (match = /^pulls\?state=all&head=([^:&]+):([^&]+)&per_page=100$/.exec(
      path,
    )) &&
    paginate
  ) {
    // Like GitHub, filter by head branch. The owner filter is left to the
    // script, so the tests see its fork check.
    const pulls = state.pulls.filter((pull) => pull.head === match[2]);
    print(pulls.map(pullJson));
  } else {
    unknown("gh", args);
  }
} else if (args[0] === "pr") {
  const rest = args.slice(1);
  const repo = takeOption(rest, "--repo");
  if (repo !== state.repo) unknown("gh", args);
  if (rest[0] === "edit" && rest.length === 4 && rest[2] === "--body-file") {
    if (rest[3] !== "-") unknown("gh", args);
    findPull(state, rest[1]).body = stdin;
  } else if (rest[0] === "ready" && rest.length === 2) {
    findPull(state, rest[1]).draft = false;
  } else if (rest[0] === "create") {
    const draft = rest.includes("--draft");
    if (draft) rest.splice(rest.indexOf("--draft"), 1);
    const head = takeOption(rest, "--head");
    const base = takeOption(rest, "--base");
    const title = takeOption(rest, "--title");
    const bodyFile = takeOption(rest, "--body-file");
    if (rest.length !== 1 || bodyFile !== "-" || !head || !base || !title)
      unknown("gh", args);
    const pull = createPull(state, { head, base, title, body: stdin, draft });
    process.stdout.write(`${pull.url}\n`);
  } else {
    unknown("gh", args);
  }
  writeState(state);
} else {
  unknown("gh", args);
}
