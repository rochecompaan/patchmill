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
- Before `SKILL.md` section 2 decides, and again before each reviewer dispatch,
  run `subagent({ action: "models", agent: "reviewer", cwd })`, with the same
  `cwd` as the reviewer dispatch. The settings of that checkout apply to the
  dispatch. It prints the reviewer's `Effective model`, `Source`, `Thinking`,
  and `Current session model`, with all settings applied. A `Source` that ends
  with `override` or `agent config` is the reviewer's configured model, item 3
  of section 2. A `Source` of `inherits current session model` or
  `<scope> defaultModel` means that no reviewer model is configured. The suffix
  `(unavailable in the active model registry)` marks a model that cannot run.
- When the chosen model is the reviewer's configured model, omit `model`. The
  `subagent` tool then applies the configured model and thinking level. An
  explicit `model` overrides that setting.
- Pass a model that section 2 names exactly as it is named.
- When section 12 selects the session's own model as the fallback, copy
  `Current session model` from the lookup exactly, also when the registry list
  does not show it. Apply the exclusions of section 2 to it first.
- In all other cases, choose from the IDs under the
  `Available models in this session's registry` heading of
  `subagent({ action: "models" })`, and copy the `provider/id` exactly. Other
  IDs in the output, such as `Current session model`, are not candidates. The
  list shows at most 80 IDs. Never compose an ID.
- Put the thinking level in a model suffix, such as `provider/id:high`. Use only
  `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. Never add
  `:default`: it fails with "Unknown subagent model".
- After the run, find its metadata file by the run ID. When `PI_SESSION_FILE` is
  set, run `find "$(dirname "$PI_SESSION_FILE")" -name '<run id>_*_meta.json'`,
  and then search up to three parent folders, one level at a time. Its `model`
  field is the launched `provider/id:thinking` for the `Model` cell. When it has
  no thinking suffix, write the thinking level as `default`. Without the file,
  write the requested model and mark it `requested`.
- Set the subagent's timeout to fit the branch. The default can be too short for
  a large branch. When the subagent times out or is stopped, read that attempt's
  report file before you start another reviewer. It counts only when its last
  line is the completion marker (`SKILL.md` section 5).
- When the caller gives reviewer rules, such as `async: true` with `bg_wait`,
  they replace the advice in this section. In unattended mode with a deadline,
  `SKILL.md` section 12 says how to wait for and stop a reviewer.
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
