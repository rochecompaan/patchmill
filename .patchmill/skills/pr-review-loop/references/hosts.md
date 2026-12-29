# Host commands

`SKILL.md` gives the GitHub commands inline. This file gives the command for
each host step on GitHub and on Forgejo. Find the host from the project's
Patchmill configuration (`host.provider` and `host.login`), or from the `origin`
remote.

On Forgejo:

- Add `--login <host.login>` to every `tea` command when the configuration names
  a login.
- Add `--repo <owner>/<repo>` from the `origin` remote to every `tea` command.
- Write each JSON payload to a temporary file with `jq`, for example
  `jq -Rs '{body: .}' < body.md > payload.json`, and pass it as `-d @<json>`.
  Never pass a body as a command-line field. A body can be large, and it can
  start with `[` or `{`.

`{owner}` and `{repo}` are the owner and name of the repository. `<n>` is the
pull request or issue number.

| Step                                            | GitHub                                                                                                                  | Forgejo                                                                                                         |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Find the PR of the branch                       | `gh api --paginate -X GET 'repos/{owner}/{repo}/pulls' -f state=open -f head=<head owner>:<branch>`                     | `tea api '/repos/{owner}/{repo}/pulls?state=open&page=<p>'` for each page, until a page is empty                |
| Read the PR                                     | `gh pr view <n> --json number,url,state,body,baseRefName,headRefName,headRefOid,isDraft,closingIssuesReferences,author` | `tea api /repos/{owner}/{repo}/pulls/<n>`                                                                       |
| Linked issues                                   | `closingIssuesReferences` of the PR                                                                                     | The `Closes #N` and `Refs #N` lines of the PR body                                                              |
| Read an issue                                   | `gh issue view <n> --json title,body`                                                                                   | `tea api /repos/{owner}/{repo}/issues/<n>`                                                                      |
| The host account                                | `gh api user --jq .login`                                                                                               | `tea api /user`, field `login`                                                                                  |
| List report comments with their authors         | `gh api repos/{owner}/{repo}/issues/<n>/comments --paginate` with the `--jq` filter of `SKILL.md` section 9             | `tea api '/repos/{owner}/{repo}/issues/<n>/comments?page=<p>'` for each page, until a page is empty             |
| Post a report comment                           | `gh api -X POST repos/{owner}/{repo}/issues/<n>/comments -F body=@<file>`                                               | `tea api -X POST /repos/{owner}/{repo}/issues/<n>/comments -d @<json>`                                          |
| Add the marker to a posted comment              | `gh api -X PATCH repos/{owner}/{repo}/issues/comments/<id> -F body=@<file>`                                             | `tea api -X PATCH /repos/{owner}/{repo}/issues/comments/<id> -d @<json>`                                        |
| Write the PR body                               | `gh pr edit <n> --body-file <file>`                                                                                     | `tea api -X PATCH /repos/{owner}/{repo}/pulls/<n> -d @<json>`                                                   |
| Find a follow-up issue that exists already      | `gh issue list --state all --limit 100 --json number,author,body`                                                       | `tea api '/repos/{owner}/{repo}/issues?type=issues&state=all&limit=50'`                                         |
| Create a follow-up issue that the author picked | `gh issue create --title <title> --body-file <file>`                                                                    | `tea api -X POST /repos/{owner}/{repo}/issues -d @<json>`, with `jq -Rs --arg t <title> '{title: $t, body: .}'` |

Notes:

- **Find the PR of the branch.** On GitHub, `-f` encodes the branch name in the
  query. On both hosts, keep only the pull requests whose head branch and head
  repository match the current branch. Stop when there is none or more than one.
  Never use a list command that can cut the result short, such as `gh pr list`
  with its default limit.
- **Read the PR.** On Forgejo, the PR is a draft when its `draft` field is true
  or its title starts with `WIP:` or `Draft:`. The head commit is `head.sha`,
  the head branch is `head.ref`, the base branch is `base.ref`, and the author
  is `user.login`.
- **The host account.** When the command fails, for example with a GitHub App
  installation token, the trusted authors come from the PR author and the
  configuration only, as `SKILL.md` section 3 says.
- **Post a report comment.** Both commands return the new comment as JSON, with
  `id`, `user.login`, and `html_url`. The loop does not use `gh pr comment`,
  because it prints only the URL.
- **Comment pages.** On Forgejo, read every page. A missed page can hide a
  report comment, and the loop then reuses a round number.
