import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  choose,
  FLOW,
  scriptedParticipant,
  setupWorkflow,
  type Mode,
} from "../../test-support/workflow-fixture.ts";

for (const mode of ["labels", "local", "control-plane"] satisfies Mode[])
  test(`a workflow runs from start to end in ${mode} mode`, async (t) => {
    const f = await setupWorkflow(t, { mode });
    const first = f.engine();
    await first.start("flow");
    assert.deepEqual(await first.advance(), { kind: "waiting", step: "check" });
    assert.deepEqual(f.statuses, ["inProgress"]);

    // A pause: the base changes, and a new engine continues the old copy.
    await f.push({
      "workflow.yaml": FLOW.replace("Is the change good?", "New question?"),
      approved: "exit 0\n",
    });
    const people = scriptedParticipant({
      ask: [
        choose("approved"),
        async (step) => {
          assert.match(step.refused!, /No approval file/);
          await fs.writeFile(join(await f.runFolder(), "approved"), "");
          return { kind: "chosen", exit: "approved", by: "maintainer" };
        },
        choose("approved"),
      ],
    });
    const second = f.engine(people.participant);
    await fs.writeFile(join(await f.runFolder(), "ready"), "");
    assert.deepEqual(await second.advance(), { kind: "ended", status: "done" });
    assert.deepEqual(
      people.asked.map(({ question, visit }) => ({ question, visit })),
      [
        { question: "Is the change good?", visit: 3 },
        { question: "Is the change good?", visit: 3 },
      ],
    );
    assert.deepEqual(people.asked[0]!.options, [
      { exit: "approved", label: "Yes, finish" },
      { exit: "rejected", label: "No, stop here" },
    ]);

    // `step set` reopens the ended run.
    const { visit } = (await second.current())!;
    assert.deepEqual(
      await second.setStep({ visit, step: "approve", note: "Once more" }),
      { ok: true, now: 'The run is now at step "approve".' },
    );
    assert.deepEqual(await second.advance(), { kind: "ended", status: "done" });

    const finished = await fs.readFile(
      join(await f.runFolder(), "finished"),
      "utf8",
    );
    assert.equal(finished, "T-1\nT-1\n");
    const state = await f.state();
    const changes = [
      ["prepare", 1, "done", "check", "script", "none"],
      ["check", 2, "ready", "approve", "script", "none"],
      ["approve", 3, "approved", "finish", "maintainer", "passed"],
      ["finish", 4, "done", "done", "script", "none"],
      ["finish", 4, undefined, "approve", "maintainer", "skipped"],
      ["approve", 5, "approved", "finish", "maintainer", "passed"],
      ["finish", 6, "done", "done", "script", "none"],
    ];
    assert.deepEqual(
      state.history.map(({ step, visit, exit, target, by, guard }) => [
        step,
        visit,
        exit,
        "goto" in target ? target.goto : target.end,
        by,
        guard,
      ]),
      changes,
    );
    assert.equal(state.history[4]!.note, "Once more");
    assert.deepEqual(f.statuses, ["inProgress", "done", "inProgress", "done"]);

    // Control-plane mode has no ledger yet, so its events stay in the file.
    const events = f.ledger ? await f.ledger.readAfter(0) : state.unsentEvents;
    assert.equal(state.unsentEvents.length, f.ledger ? 0 : 8);
    assert.deepEqual(events[0]!.type, "workflow-run.started");
    assert.deepEqual(
      events.slice(1).map((event) => {
        assert.ok(event.type === "workflow-step.changed");
        const { payload } = event;
        return [
          payload.step,
          payload.visit,
          payload.exit,
          "goto" in payload ? payload.goto : payload.end,
          payload.by,
          payload.guard,
        ];
      }),
      changes,
    );
  });
