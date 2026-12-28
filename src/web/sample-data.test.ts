import assert from "node:assert/strict";
import { test } from "node:test";
import { createSampleRunDataSource } from "./sample-data.ts";
import { sampleThreads } from "./samples/threads.ts";

test("sample projection covers every state without exposing mutable fixtures", async () => {
  const source = createSampleRunDataSource();
  const snapshot = await source.snapshot();
  assert.equal(snapshot.source, "sample");
  assert.equal(snapshot.syncedAt, null);
  const waitingSample = snapshot.issues.find((i) => i.status === "waiting");
  assert.equal(waitingSample?.waitingReason, "Question");
  assert.equal(waitingSample?.waits.length, 1);
  assert.deepEqual(
    new Set(snapshot.issues.map((i) => i.status)),
    new Set([
      "none",
      "working",
      "waiting",
      "idle",
      "paused",
      "blocked",
      "done",
    ]),
  );
  assert.equal(new Set(snapshot.issues.map((i) => i.column)).size, 7);
  assert.equal(Reflect.set(snapshot.issues[0]!, "title", "changed"), false);
  assert.deepEqual((await source.snapshot()).issues, snapshot.issues);
});
test("every board summary has matching detail and valid artifacts", async () => {
  const snapshot = await createSampleRunDataSource().snapshot();
  const kinds = new Set<string>();
  const prs = new Set<string>();
  for (const summary of snapshot.issues) {
    const detail = snapshot.details[String(summary.number)]!;
    assert.deepEqual(detail.summary, summary);
    assert.deepEqual(
      summary.artifacts,
      detail.artifacts.map(({ id, kind, title }) => ({ id, kind, title })),
    );
    assert.equal(
      new Set(detail.thread.map((e) => e.id)).size,
      detail.thread.length,
    );
    for (const event of detail.thread) {
      if (event.at) assert.ok(Number.isFinite(Date.parse(event.at)));
      if (event.kind === "artifact")
        assert.ok(detail.artifacts.some((a) => a.id === event.artifactId));
      assert.equal("html" in event, false);
    }
    for (const artifact of detail.artifacts) {
      kinds.add(artifact.kind);
      if (artifact.preview.kind === "gallery")
        assert.ok(artifact.preview.shots.length > 0);
    }
    summary.pullRequests.forEach((pr) => prs.add(pr.kind));
  }
  assert.deepEqual(
    kinds,
    new Set(["spec", "plan", "mockup", "diagram", "shots"]),
  );
  assert.ok(prs.has("spec") && prs.has("plan"));
});
test("missing sample threads fail at the projection boundary with the issue number", () => {
  const descriptor = Object.getOwnPropertyDescriptor(sampleThreads, "227")!;
  Reflect.deleteProperty(sampleThreads, "227");
  try {
    assert.throws(
      () => createSampleRunDataSource(),
      /Missing sample thread for issue #227/,
    );
  } finally {
    Object.defineProperty(sampleThreads, "227", descriptor);
  }
});

test("sample issues are view only", async () => {
  const source = createSampleRunDataSource();
  const snapshot = await source.snapshot();
  assert.equal(snapshot.sessions, false);
  for (const detail of Object.values(snapshot.details))
    assert.equal(detail.session, null);
  let reset: unknown;
  source.subscribe({ issue: 298, lastEventId: null }, (u) => {
    if (u.kind === "reset") reset = u.issue;
  });
  assert.equal((reset as { sessions: boolean }).sessions, false);
});

test("every sample issue has a text, and its card counts the comments", async () => {
  const source = createSampleRunDataSource();
  const counts = new Set<number>();
  for (const summary of (await source.snapshot()).issues) {
    const text = await source.issueText!(summary.number);
    assert.equal(text?.title, summary.title);
    assert.equal(text.url, summary.url);
    assert.ok(text.description.blocks.length > 0);
    assert.equal(summary.commentCount, text.comments.length);
    counts.add(text.comments.length);
    assert.doesNotMatch(JSON.stringify(text), /patchmill:kernel-comment/);
  }
  assert.ok(counts.has(0) && counts.size > 1);
  assert.equal(await source.issueText!(99999), null);
});
