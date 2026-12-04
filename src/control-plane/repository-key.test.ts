import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "../config/config.ts";
import type { CommandRunner } from "../process/command.ts";
import { readRepositoryKey, repositoryKey } from "./repository-key.ts";

test("repositoryKey lowercases host, owner, and repo", () => {
  assert.equal(
    repositoryKey({
      provider: "github-gh",
      host: "GitHub.com",
      owner: "RocheCompaan",
      repo: "PatchMill",
    }),
    "github-gh:github.com/rochecompaan/patchmill",
  );
});

test("readRepositoryKey combines the origin host and the host repository", async () => {
  const runner: CommandRunner = async () => ({
    code: 0,
    stdout: "git@code.example.org:fork/r.git\n",
    stderr: "",
  });
  const key = await readRepositoryKey({
    config: parseConfig({ host: { provider: "forgejo-tea" } }),
    host: {
      repository: async () => ({
        owner: "Up",
        repo: "R",
        defaultBranch: "main",
      }),
    },
    runner,
    repoRoot: "/repo",
  });
  assert.equal(key, "forgejo-tea:code.example.org/up/r");
});
