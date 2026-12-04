import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandRunner } from "../process/command.ts";
import { originHost, originRepository } from "./origin.ts";

const runnerFor =
  (origin: string): CommandRunner =>
  async () => ({ code: 0, stdout: `${origin}\n`, stderr: "" });

test("originHost reads scp, ssh, and https origins", async () => {
  assert.equal(
    await originHost(runnerFor("git@GitHub.com:o/r.git"), "/repo"),
    "github.com",
  );
  assert.equal(
    await originHost(runnerFor("ssh://git@code.example.org:2222/o/r"), "/repo"),
    "code.example.org",
  );
  assert.equal(
    await originHost(runnerFor("https://code.example.org:3000/o/r"), "/repo"),
    "code.example.org",
  );
  assert.equal(
    await originRepository(
      runnerFor("https://code.example.org:3000/o/r"),
      "/repo",
    ),
    "o/r",
  );
});

test("originHost rejects an origin without a host", async () => {
  await assert.rejects(
    originHost(runnerFor("/srv/git/o/r.git"), "/repo"),
    /Cannot parse origin/,
  );
});
