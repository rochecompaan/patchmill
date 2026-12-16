# Pi usage fixtures

These files are cut from real Pi session logs in the Patchmill clone's
`.patchmill/runs`. The cut keeps IDs, timestamps, roles, models, providers,
`usage`, and the subagent `details` fields that the parser reads. Message text,
summaries, and tool arguments are `"…"`. Paths in `sessionFile` and
`transcriptPath` start with `/fixture/`. A `subagent-notify` entry names its
child file relative to the source directory, so that the fixtures work in a
temporary copy. Tests copy this tree before they change it.

The `issue-7` attempts, the triage source, the Issue ranking source, and the
Retro source are fixture names. The list names the real file of each row.

- `runs/issue-7/20261201-100000-aaaa/sessions/1/session.jsonl`: Rows 1, 2, 6, 8,
  17, and the compaction row 159 of the issue-211 implementation subagent
  session `317a22ad-…/run-0/session.jsonl`. The zero-token error row is the
  first such row of `issue-301/20261113-215543-bc22/sessions/3`, with a
  timestamp moved into this session.
- `runs/issue-7/20261201-100000-aaaa/sessions/2/session.jsonl`: Rows 1, 2, 115,
  117, and 168 of `issue-233/20261212-093953-3efc/sessions/2/session.jsonl`
  (header, `r1` launch and wait, `r3` launch). The second `r1` wait is row 117
  with a new ID and a later timestamp. The priced message is row 6 of issue-211
  with a new ID and time.

  The two-child `subagent` result is row 79 of
  `issue-229/20261123-144448-d890/sessions/1/console-planning.jsonl` (an
  Unpriced `claude-bridge` child with `cost: 0`), with the first child of row 43
  of the issue-129 implementation session `2026-08-01T16-34-28-879Z_….jsonl`
  added before it.

  The aggregate row is **derived**: row 89 of the same issue-229 file with its
  child `usage` removed. No real `subagent` result lacks child usage.

  The `r2` launch and its `subagent-notify` entry are rows 98 and 100 of
  `issue-173/20261113-223347-3ce6/sessions/3/2026-11-14T03-26-56-526Z_….jsonl`,
  with timestamps moved into this session.

- `runs/issue-7/20261201-100000-aaaa/sessions/2/e9d81c03/…`: Rows 1 and 7 of the
  issue-173 Console child session `17fd2d8e-…/run-0/session.jsonl`. A child
  session file in a subfolder never counts.
- `runs/issue-7/20261201-100000-aaaa/sessions/2/subagent-artifacts/`: Row 9 of
  the same child session, as a transcript.
- `external/child-r2.jsonl`: Rows 1, 2, 7, and 9 of the same issue-173 child
  session.
- `runs/issue-7/20261202-100000-bbbb/sessions/1/console-planning.jsonl`: The
  first two replies and the `e489effc` async launch (row 36) of
  `issue-367/20261115-154742-2bfe/sessions/1/console-planning.jsonl`, the real
  #367 shape.
- `runs/issue-7/console/2026-11-15T06-32-23-223Z_….jsonl`: Row 1, the first
  reply, and the `subagent-notify` row 97 of the issue-367 Console log.
- `external/child-r4.jsonl`: Rows 1, 2, 7, and 10 of the issue-367 Console child
  session `e489effc-…/run-0/session.jsonl`.
- `runs/issue-7/20261202-100000-bbbb/sessions/2/2026-11-14T…jsonl`: A real Pi
  fork: rows 1, 10, 12, 17, 263, and 265 of the issue-173 file above. Rows 10,
  12, and 17 are copies with earlier timestamps.
- `runs/issue-7/20261204-100000-ffff/`: The `No reply` row that
  `recordPlanningUsage` writes.
- `runs/issue-7/20261205-100000-0001/`: An interactive attempt whose planning
  folder lost its projection.
- `runs/triage/20261201-090000-cccc/`: Rows 1, 2, and 6 of
  `triage/20261211-141135-0daa/sessions/1`.
- `runs/selection/20261201-080000-dddd/`: Rows 1, 2, and 7 of
  `selection/20261215-170438-48e0/sessions/1`.
- `runs/issue-7/retros/20261203-100000-eeee/`: **Derived**: the triage rows
  above. The clone has no unattended Retro session log.

`history.jsonl`, `result.json`, `source.json`, and `retro.json` hold only the
fields that usage recording reads.
