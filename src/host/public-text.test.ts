import assert from "node:assert/strict";
import test from "node:test";
import { redactLocalPaths } from "./public-text.ts";

const roots = { repoRoot: "/home/u/proj", home: "/home/u" };

const rows: [string, string][] = [
  [
    "fatal: '/home/u/proj/.worktrees/agent-1' is missing",
    "fatal: '.worktrees/agent-1' is missing",
  ],
  ["cwd /home/u/proj.", "cwd ./."],
  ["cwd /home/u/proj", "cwd ./"],
  ["cwd /home/u/proj/ now", "cwd ./ now"],
  ["see /home/u/.cache/pi/x.log", "see ~/.cache/pi/x.log"],
  ["/home/u/proj-test/a and /home/u/proj/b", "~/proj-test/a and b"],
  ["/home/u/proj/a /home/u/proj/b", "a b"],
  [
    "https://github.com/owner/repo/pull/3",
    "https://github.com/owner/repo/pull/3",
  ],
  ["see /home/u/proj/.", "see ."],
  ["x/home/u/proj/a", "x/home/u/proj/a"],
  ["/tmp/x.log", "/tmp/x.log"],
];

for (const [input, expected] of rows) {
  test(`redacts local roots: ${input}`, () => {
    assert.equal(redactLocalPaths(input, roots), expected);
  });
  test(`a repository root with a trailing slash behaves the same: ${input}`, () => {
    assert.equal(
      redactLocalPaths(input, { ...roots, repoRoot: "/home/u/proj/" }),
      expected,
    );
  });
}

test("short roots leave URLs unchanged", () => {
  const short = { repoRoot: "/repo", home: "/root" };
  for (const url of [
    "PR: https://github.com/owner/repo/pull/3",
    "https://github.com/acme/root/pull/3",
  ])
    assert.equal(redactLocalPaths(url, short), url);
  assert.equal(redactLocalPaths("see /root/x", short), "see ~/x");
});

test("an empty root and the file system root change nothing", () => {
  const text = "see /home/u/proj/a and /tmp/b";
  assert.equal(redactLocalPaths(text, { repoRoot: "", home: "/" }), text);
});
