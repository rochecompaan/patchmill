# Pi usage fixtures of pi-subagents 0.91

These files are cut from the real sessions of issue #336 in the Patchmill
clone's `.patchmill/runs/issue-336`. The cut follows the rules of
`../pi-usage/README.md`: message text is `"…"`, and each path starts with
`/fixture/`.

pi-subagents 0.91 first writes a `type: "usage"` row for a child. The tool
result that follows holds the same usage in its child entry.

- `background/session.jsonl`: Rows of
  `20261226-112634-1876/sessions/2/session.jsonl`: the header (1), the first
  reply (8), and the launch (94), usage row (97), and `subagent_wait` result
  (98) of run `4c13c2ef-…`.
- `foreground/2026-12-26T09-17-41-530Z_….jsonl`: Rows of the Console log with
  the same name in `console/`: the header (1), and the usage row and `subagent`
  result of the runs `47c5af24-…` and `cf9ae9f7-…` (89, 92, 108, 110).
