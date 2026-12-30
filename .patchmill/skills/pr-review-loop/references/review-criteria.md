# Review Criteria

Use these criteria with `reviewer-prompt.md`. Where they overlap with the
general advice in the prompt, these criteria govern. They do not override the
approved scope, the reviewer's read-only rule, or the rule against starting
other agents.

## Finding filters

Report only discrete, actionable problems that this diff introduces or makes
worse. For each finding, identify an affected path, proven impact, and an
actionable correction. Do not report speculation about unknown callers or author
intent. An unsupported concern belongs only in Declined to judge, for an author
decision. Do not also list it in Issues, even as an explanatory bullet. Grade
each finding that passes these filters with the Severity rules below.

A structural finding needs concrete evidence, not user impact. The added
branches, flags, or wrappers, the duplicated helper, or a line count are proof.
Do not move such a finding to Declined to judge because it is a judgment.

An intentional required change is not a defect by itself. Intent does not excuse
a security fault or a broken requirement. Keep reasonable user expectations in
scope even when the specification has no example. Keep pre-existing problems out
of the fix step unless this diff makes them worse.

## Severity

These rules decide the severity of each finding. They apply to all kinds of
software under review.

**Required fields.** Each Critical or Important finding states:

- **Trigger:** who or what makes the bad input or state, and whether the
  software under review or its callers can make it in normal use.
- **Cost if wrong:** what goes wrong in production, and the cost of a fix after
  merge.

A Critical or Important finding without these two fields is not complete. For a
structural finding, the trigger is the change that adds the structure, and the
cost if wrong is the maintenance work that it causes.

**Realistic trigger.** A trigger is realistic when one of these can make it:

- the software under review, or a caller that the requirements name;
- a normal user setup, with default or common configuration;
- untrusted input that crosses a trust boundary.

A trigger that needs a deliberately unusual local setup is Minor by default,
when none of the realistic sources above can also make it. Untrusted input that
crosses a trust boundary is always realistic, so a security finding keeps its
severity also in an unusual setup. The silent-data-loss rule below can also keep
the severity. Examples are Git replace objects or graft files, changed fetch ref
mappings, hidden index flags such as assume-unchanged or skip-worktree,
`status.showUntrackedFiles=no`, hard links into installed files, and control
characters in paths. An input that no caller makes is also Minor by default,
under the same condition: none of the realistic sources above can make it.

**Silent data loss.** If the trigger makes the software lose or overwrite user
data and tell nobody, the finding keeps its severity, also with an unusual
setup. One exception applies: **trust the platform**. Some setups make the
platform itself report a wrong state. For example, a graft can make Git report
an unmerged tip as merged. In that case, the finding is Minor when the trigger
is an unusual setup and the code is no less safe than the platform's own safe
command for the same state, for example `git branch -d` or
`git worktree remove`. Name that command in the finding. When the code is less
safe than the command, or when it has its own logic error, the exception does
not apply. A realistic trigger that loses data silently always keeps its
severity.

**Planned caller.** For code that nothing calls yet, judge the trigger by the
planned caller that the requirements name. The lack of a caller does not lower
the severity by itself.

**Cost if wrong.** Fail-closed behavior lowers the severity by one level.
Fail-closed means that the software stops with a clear error and changes
nothing. This lowering does not apply to a failure that is silent, loses data,
or crosses a security boundary. Such a failure keeps the grade that the rules
above give it.

**Smallest mechanism.** For each correction, say whether it adds a new
mechanism: a new branch, mode, flag, configuration check, or guard layer. When
the trigger is Minor, or a documented limit answers the finding, give the
documented limit as the correction. When a finding is in code that an earlier
round's fix added, name that earlier finding ID. Also say whether a revert of
that fix, with a recorded known limit, is the smaller correction.

Report a finding with an unusual-setup trigger in Issues, with the grade that
these rules give it. It is not a "Declined to judge" item, because the reviewer
can grade it.

## Error boundaries

Evaluate each changed error handler at its actual boundary. Prefer propagation
unless local recovery preserves correctness. Flag swallowed parse errors,
misleading empty results, log-and-continue behavior, and fallback values that
hide a failure.

A compatibility fallback requires an explicit requirement and tested behavior. A
boundary can translate an error, but it must not report false success. Match
errors by stable identifiers or codes, not message text.

## Security and operations

For changed paths that process untrusted input, inspect trusted redirect
destinations, parameterized SQL, and output escaping. For server-side URLs,
inspect local-resource access through DNS resolution and redirects.

Inspect back pressure and concrete operational risk. A report must name the
failure mechanism or operator intervention that can occur. Do not make a general
reliability claim without that mechanism.

## Structure

Correct behavior alone does not pass review. Look hard for a reframe that
deletes complexity instead of moving it around. Prefer the version where whole
branches, flags, helpers, or layers disappear. A cleaner version of the same
messy idea is not enough when a simpler idea is visible.

Add one Structure result for every item below. Each result gives evidence or a
reason that the item does not apply. State a finding once in Issues, then refer
to it from Structure.

1. **Complexity removal:** Identify new branches, modes, or layers that a
   simpler model can remove.
2. **Readability:** Identify changes that add concepts a reader must hold, make
   a module harder to scan, or move complexity without deleting it.
3. **Module growth:** Identify a file that crosses from fewer than 1,000 lines
   to more than 1,000 lines, or breaks a stricter documented project limit.
4. **Shared paths:** Identify new special cases or feature logic spread through
   unrelated shared code.
5. **Abstraction value:** Identify wrappers or generic machinery without a clear
   benefit.
6. **Type boundaries:** Identify casts, optionality, or loose values that hide
   an invariant.
7. **Canonical ownership:** Identify logic that duplicates an existing helper or
   belongs in an established layer.
8. **Orchestration:** Identify unnecessary serialization or partial updates that
   add complexity or correctness risk.

A structural exception needs structural justification. Green tests alone do not
justify it. An in-scope structural defect is presumed Important. A missed
simplification within the diff's own scope is also Important. This covers
branches, flags, wrappers, or helpers that the diff adds and a simpler model
would remove. Make a reframe that reaches beyond the diff a non-blocking
recommendation for an author decision, with its cost if wrong. Keep speculative
style suggestions Minor.

Report structural findings before cosmetic ones. Give a few high-conviction
findings rather than a long list of small points.

## Command evidence and callouts

List each validation command, its result, and where the evidence is. State every
command that was not run or is not available as an explicit unknown. Keep diff
findings, validation blockers, and operator blockers separate.

End the review report with this exact final section:

## Human Reviewer Callouts (Non-Blocking)

List applicable migrations, dependency changes, permission or authentication
changes, breaking public contracts, and irreversible operations. If none apply,
write `- (none)`. These callouts are informational. A callout alone does not
change the verdict or create a fix item.

---

Adapted, with its author's permission, from the Patchmill review appendix
(<https://github.com/rochecompaan/patchmill>).
