// A fake `tea` for the Shared script tests. It answers only the calls that the
// Forgejo scripts make, and exits 1 for anything else.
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
const rest = [...args];
const repo = takeOption(rest, "--repo");
const login = takeOption(rest, "--login");
const stdin = rest.includes("@-") ? readStdin() : undefined;
record("tea", args, stdin);
failIfAsked(state, args);
if (repo !== state.repo) unknown("tea", args);
if ((state.teaLogin ?? undefined) !== login) unknown("tea", args);

function pullJson(pull) {
  const merged = isMerged(pull);
  return {
    number: pull.number,
    state: isOpen(pull) ? "open" : "closed",
    merged,
    merge_commit_sha: merged ? (pull.mergeCommit ?? null) : null,
    draft: pull.draft === true,
    title: pull.title ?? "A pull request",
    body: pull.body ?? "",
    head: {
      ref: pull.headDeleted ? `refs/pull/${pull.number}/head` : pull.head,
      label:
        pull.headLabel ?? `${(pull.headRepo ?? "").split("/")[0]}:${pull.head}`,
      repo: pull.headRepo === null ? null : { full_name: pull.headRepo },
    },
    base: { ref: pull.base ?? "main" },
    html_url: pull.url,
  };
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

const prefix = "/repos/{owner}/{repo}/";
if (rest[0] === "api") {
  rest.shift();
  const method = takeOption(rest, "--method") ?? "GET";
  const data = takeOption(rest, "-d");
  if (rest.length !== 1 || !rest[0].startsWith(prefix)) unknown("tea", args);
  const path = rest[0].slice(prefix.length);
  let match;
  if (method === "GET" && data === undefined) {
    if ((match = /^issues\/(\d+)$/.exec(path))) {
      print(issueJson(state, match[1]));
    } else if ((match = /^pulls\/(\d+)$/.exec(path))) {
      print(pullJson(findPull(state, match[1])));
    } else if ((match = /^pulls\?state=all&page=(\d+)&limit=50$/.exec(path))) {
      // A server can cap the page size below the limit.
      const size = state.pageSize ?? 50;
      const page = Number(match[1]);
      print(state.pulls.slice((page - 1) * size, page * size).map(pullJson));
    } else {
      unknown("tea", args);
    }
  } else if (
    method === "PATCH" &&
    data === "@-" &&
    (match = /^pulls\/(\d+)$/.exec(path))
  ) {
    const fields = JSON.parse(stdin);
    const pull = findPull(state, match[1]);
    for (const key of Object.keys(fields)) {
      if (key !== "title" && key !== "body") unknown("tea", args);
      pull[key] = fields[key];
    }
    writeState(state);
    print(pullJson(pull));
  } else {
    unknown("tea", args);
  }
} else if (rest[0] === "pulls" && rest[1] === "create") {
  rest.splice(0, 2);
  const head = takeOption(rest, "--head");
  const base = takeOption(rest, "--base");
  const title = takeOption(rest, "--title");
  const body = takeOption(rest, "--description");
  if (rest.length !== 0 || !head || !base || title === undefined)
    unknown("tea", args);
  const pull = createPull(state, { head, base, title, body, draft: false });
  writeState(state);
  process.stdout.write(`#${pull.number} ${pull.title}\n`);
} else {
  unknown("tea", args);
}
