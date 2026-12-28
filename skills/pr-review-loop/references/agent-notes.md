# Agent notes

How to start a fresh-context reviewer and choose its model in the coding agents
most of the team uses. Check the names below against your installed version's
help before you rely on them.

## Any agent

- Start the reviewer as a subagent of the current session, with a fresh context.
  Do not start a separate agent process from the command line. It runs outside
  the session's setup and can be billed differently.
- The reviewer needs the filled-in prompt, `review-criteria.md`, and a way to
  read the diff. If the reviewer cannot run shell commands, save the diff first
  and name the files in the prompt. `<pr>` is the PR number, so reviews of two
  PRs on one machine do not overwrite each other's files:

  ```bash
  git diff --stat <base>..<reviewed> > /tmp/pr-review-loop-<pr>-r<round>.stat
  git diff <base>..<reviewed> > /tmp/pr-review-loop-<pr>-r<round>.diff
  ```

- Start the reviewer from the repository root, so it can read the files the diff
  touches.
- Give the reviewer read-only tools when the agent lets you choose.

## Pi

- Start the reviewer with the `subagent` tool, agent `reviewer`, with a fresh
  context (not a fork of your session).
- Choose the reviewer's model this way. Never compose or guess a model ID.
  - Run `subagent_agents({ agent: "reviewer" })`. A `Model:` line means that the
    reviewer has a configured model. Use it: dispatch without `model`. An
    explicit `model` replaces the configured model.
  - No `Model:` line means that no model is configured.
  - If the launch fails because the configured model is not available, do not
    choose another model yourself. Ask the author. When nobody can answer, use
    the session model, which `printf '%s/%s\n' "$PI_PROVIDER" "$PI_MODEL"`
    prints, and say so in the result.
  - To pass another model, which `SKILL.md` section 2 must allow, copy its exact
    `provider/id` from the project rules, or from that command. Put a thinking
    level in a suffix, such as `:high`. Never add `:default`.
- Set the subagent's timeout to fit the branch. The default can be too short for
  a large branch. When the subagent times out or is stopped, read that attempt's
  report file before you start another reviewer. It counts only when its last
  line is the completion marker (`SKILL.md` section 5).
- When the caller gives reviewer rules, such as `async: true` with
  `subagent_wait`, they replace the advice in this section. In unattended mode
  with a deadline, `SKILL.md` section 12 says how to wait for and stop a
  reviewer.
- The `reviewer` agent's tools depend on your configuration. Check its tool list
  before the first round. Save the diff to files only when it has no shell. When
  it has a shell, the read-only rule rests on the prompt alone.
- If the subagent fails because its model provider needs an extension that a
  foreground subagent does not load, start it as a background (async) subagent
  instead.

## Claude Code

- Start the reviewer with the Agent tool (called Task in older versions). Use a
  read-only reviewer agent if the project defines one. Choose its model with the
  tool's `model` setting.
- Claude Code subagents run only Claude models, so the run uses one model
  family. Say so in the Result line, as `SKILL.md` describes.
