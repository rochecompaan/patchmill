import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { DEFAULT_CONFIG } from "../config/config.ts";
import { runCommand, type CommandRunner } from "../process/command.ts";
import type { Artifact } from "./api-types.ts";
import {
  createDocumentCache,
  createIssueDocumentReader,
  issueRefsFingerprint,
} from "./issue-documents.ts";

const BRANCH = "agent/issue-9-docs";
const SPEC = "docs/specs/2026-11-20-issue-9-docs-design.md";
const PLAN = "docs/plans/2026-11-20-issue-9-docs-plan.md";
const MOCKUP = "docs/mockups/m.html";
const SHOW_ME = "docs/specs/2026-11-20-issue-9-docs-design-show-me.html";
const PAGE = "docs/specs/2026-11-20-issue-9-docs-system-design-page.html";
const SPEC_BODY =
  "# Docs\n\nSee [Full-page mockup](../mockups/m.html) and " +
  "[](../specs/2026-11-20-issue-9-docs-design-show-me.html).\n";
const id = (kind: string, path: string) =>
  `${kind}-${createHash("sha256").update(path).digest("hex").slice(0, 12)}`;

async function repo(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), "patchmill-issue-docs-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  git("commit", "-q", "--allow-empty", "-m", "Base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const write = async (files: Record<string, string>) => {
    for (const [path, body] of Object.entries(files)) {
      await fs.mkdir(dirname(join(root, path)), { recursive: true });
      await fs.writeFile(join(root, path), body);
    }
  };
  const commit = async (files: Record<string, string>, message = "Docs") => {
    await write(files);
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const calls: string[][] = [];
  const warnings: string[] = [];
  const runner: CommandRunner = (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    return runCommand(cmd, args, opts);
  };
  const input = {
    repoRoot: root,
    config: structuredClone(DEFAULT_CONFIG),
    baseBranch: "main",
    repositoryUrl: "https://host/owner/repo",
    provider: "github-gh" as const,
    runner,
    warn: (message: string) => warnings.push(message),
  };
  return { root, git, write, commit, calls, warnings, input };
}

/** The address of a page has its content in it. Its ID does not. */
const fileId = (kind: string, path: string, body: string) => {
  const blob = createHash("sha1")
    .update(`blob ${Buffer.byteLength(body)}\0${body}`)
    .digest("hex");
  return id(kind, `${path}\0${blob}`);
};
const fileOf = (page: Artifact) => {
  assert.equal(page.preview.kind, "page");
  return page.preview.kind === "page"
    ? page.preview.url.replace("/files/issues/9/", "")
    : "";
};

const byKind = (artifacts: readonly Artifact[], kind: Artifact["kind"]) =>
  artifacts.find((a) => a.kind === kind)!;

test("local-only documents are drafts", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  const head = await r.commit({
    [SPEC]: SPEC_BODY,
    [PLAN]: "# Plan\n",
    [MOCKUP]: "<p>m</p>",
    [SHOW_ME]: "<p>d</p>",
  });
  const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  assert.deepEqual(
    docs.artifacts.map((a) => a.kind),
    ["spec", "plan", "mockup", "diagram"],
  );
  const local = `On local branch ${BRANCH}. Not pushed yet.`;
  const spec = byKind(docs.artifacts, "spec");
  assert.equal(spec.id, "spec");
  assert.equal(spec.title, "Docs");
  assert.equal(spec.path, SPEC);
  assert.equal(spec.draft, true);
  assert.equal(spec.sourceUrl, null);
  assert.equal(spec.location, local);
  assert.equal(spec.commit, head.slice(0, 7));
  assert.equal(spec.preview.kind, "document");
  const mockup = byKind(docs.artifacts, "mockup");
  assert.equal(mockup.id, id("mockup", MOCKUP));
  assert.equal(mockup.title, "Full-page mockup");
  assert.deepEqual(mockup.preview, {
    kind: "page",
    url: `/files/issues/9/${fileId("mockup", MOCKUP, "<p>m</p>")}`,
  });
  assert.equal(mockup.draft, true);
  assert.equal(mockup.location, local);
  const diagram = byKind(docs.artifacts, "diagram");
  assert.equal(diagram.id, id("diagram", SHOW_ME));
  assert.equal(diagram.title, "2026-11-20-issue-9-docs-design-show-me.html");
});

test("the system design page comes first, without a link", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  await r.commit({ [SPEC]: "# Docs\n", [PAGE]: "<p>v1</p>" });
  const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  assert.deepEqual(
    docs.artifacts.map((a) => a.kind),
    ["design", "spec"],
  );
  const page = docs.artifacts[0]!;
  assert.equal(page.id, id("design", PAGE));
  assert.equal(page.title, "Docs");
  assert.equal(page.path, PAGE);
  assert.deepEqual(page.preview, {
    kind: "page",
    url: `/files/issues/9/${fileId("design", PAGE, "<p>v1</p>")}`,
  });
  const file = await docs.file(fileOf(page));
  assert.equal(file?.body.toString("utf8"), "<p>v1</p>");
});

// A run on another computer can push. This checkout then has an old branch.
test("a pushed branch wins over a local branch that is behind it", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  await r.commit({ [SPEC]: "# Docs\n", [PAGE]: "<p>old</p>" });
  const old = r.git("rev-parse", "HEAD");
  const pushed = await r.commit({ [PAGE]: "<p>pushed</p>" });
  r.git("update-ref", `refs/remotes/origin/${BRANCH}`, pushed);
  r.git("reset", "-q", "--hard", old);
  const body = async () => {
    const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
    const file = await docs.file(fileOf(byKind(docs.artifacts, "design")));
    return file?.body.toString("utf8");
  };
  assert.equal(await body(), "<p>pushed</p>");
  await r.commit({ [PAGE]: "<p>local draft</p>" });
  assert.equal(await body(), "<p>local draft</p>");
});

// An approval question names a version. Another computer can push meanwhile.
test("a system design page has a version of its own", async (t) => {
  const r = await repo(t);
  const read = async () => {
    const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
    const page = byKind(docs.artifacts, "design");
    assert.ok(page.kind === "design");
    return { docs, page };
  };
  r.git("checkout", "-q", "-b", BRANCH);
  await r.commit({ [SPEC]: "# Docs\n", [PAGE]: "<p>v1</p>" });
  const first = await read();
  const blob = r.git("rev-parse", `HEAD:${PAGE}`);
  assert.equal(first.page.version, blob.slice(0, 7));

  await r.commit({ "README.md": "one\n" });
  assert.equal((await read()).page.version, first.page.version);

  // A merge that keeps this page brings in a commit with another one.
  r.git("checkout", "-q", "-b", "side", "HEAD~1");
  await r.commit({ [PAGE]: "<p>v2</p>" });
  r.git("checkout", "-q", BRANCH);
  r.git("merge", "-q", "-s", "ours", "-m", "merge", "side");
  assert.equal((await read()).page.version, first.page.version);

  await r.commit({ [PAGE]: "<p>v3</p>" });
  const later = await read();
  assert.notEqual(later.page.version, first.page.version);
  assert.equal(later.page.id, first.page.id);
  assert.equal(await later.docs.file(fileOf(first.page)), null);
});

/** The system design page in both orders of the two branches, or null without one. */
const pageBodies = (
  r: Awaited<ReturnType<typeof repo>>,
  specBranch: string,
  planBranch: string,
) =>
  Promise.all(
    [
      [specBranch, planBranch],
      [planBranch, specBranch],
    ].map(async (branches) => {
      const docs = await createIssueDocumentReader(r.input)(9, branches);
      const page = docs.artifacts.find((a) => a.kind === "design");
      if (!page) return null;
      return (await docs.file(fileOf(page)))?.body.toString("utf8");
    }),
  );

// Planning can update the page after the spec is approved.
test("the plan's branch decides the version of the system design page", async (t) => {
  const r = await repo(t);
  const specBranch = `${BRANCH}--spec`;
  const planBranch = `${BRANCH}--plan`;
  r.git("checkout", "-q", "-b", specBranch);
  await r.commit({ [SPEC]: "# Docs\n", [PAGE]: "<p>v1</p>" });
  r.git("checkout", "-q", "-b", planBranch);
  await r.commit({ [PLAN]: "# Plan\n", [PAGE]: "<p>v2</p>" });
  // The active branch comes first. The plan's branch also has the spec.
  const bodies = () => pageBodies(r, specBranch, planBranch);
  assert.deepEqual(await bodies(), ["<p>v2</p>", "<p>v2</p>"]);
  r.git("rm", "-q", PAGE);
  r.git("commit", "-q", "-m", "Remove");
  // The spec's branch still has v1, but Planning removed the page after that.
  assert.deepEqual(await bodies(), [null, null]);
});

test("a plan branch that never had the page uses the spec's branch", async (t) => {
  const r = await repo(t);
  const specBranch = `${BRANCH}--spec`;
  const planBranch = `${BRANCH}--plan`;
  r.git("checkout", "-q", "-b", specBranch);
  await r.commit({ [SPEC]: "# Docs\n" });
  r.git("checkout", "-q", "-b", planBranch);
  await r.commit({ [PLAN]: "# Plan\n" });
  r.git("checkout", "-q", specBranch);
  await r.commit({ [PAGE]: "<p>v1</p>" });
  assert.deepEqual(await pageBodies(r, specBranch, planBranch), [
    "<p>v1</p>",
    "<p>v1</p>",
  ]);
});

test("the page of an older spec is not the design of a revised spec", async (t) => {
  const r = await repo(t);
  const specBranch = `${BRANCH}--spec`;
  const planBranch = `${BRANCH}--plan`;
  r.git("checkout", "-q", "-b", specBranch);
  await r.commit({ [SPEC]: "# Local cache\n", [PAGE]: "<p>local</p>" });
  r.git("checkout", "-q", "-b", planBranch);
  r.git("rm", "-q", PAGE);
  await r.commit({ [SPEC]: "# Remote cache\n", [PLAN]: "# Plan\n" });
  const docs = await createIssueDocumentReader(r.input)(9, [
    planBranch,
    specBranch,
  ]);
  assert.deepEqual(
    docs.artifacts.map((a) => [a.kind, a.title]),
    [
      ["spec", "Remote cache"],
      ["plan", "Plan"],
    ],
  );
});

// Pages from before the name change keep their file name.
test("a page with the older name still opens, and its deletion counts", async (t) => {
  const r = await repo(t);
  const older = "docs/specs/2026-11-20-issue-9-docs-design-page.html";
  r.git("checkout", "-q", "-b", `${BRANCH}--spec`);
  await r.commit({
    [SPEC]: `# Docs\n\n[Design page](${older.split("/").pop()})\n`,
    [older]: "<p>older</p>",
  });
  const docs = await createIssueDocumentReader(r.input)(9, [`${BRANCH}--spec`]);
  assert.deepEqual(
    docs.artifacts.map((a) => [a.kind, a.path]),
    [
      ["design", older],
      ["spec", SPEC],
    ],
  );
  r.git("checkout", "-q", "-b", `${BRANCH}--plan`);
  r.git("rm", "-q", older);
  await r.commit({ [PLAN]: "# Plan\n" });
  assert.deepEqual(await pageBodies(r, `${BRANCH}--spec`, `${BRANCH}--plan`), [
    null,
    null,
  ]);
});

test("a linked system design page is not a mockup", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  const parent = "2026-11-01-issue-3-parent-system-design-page.html";
  await r.commit({
    [SPEC]: `# Docs\n\n[Design](${PAGE.split("/").pop()}) and [Parent](${parent})\n`,
    [PAGE]: "<p>own</p>",
    [`docs/specs/${parent}`]: "<p>parent</p>",
  });
  const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  assert.deepEqual(
    docs.artifacts.map((a) => [a.kind, a.path]),
    [
      ["design", PAGE],
      ["spec", SPEC],
    ],
  );
});

// A linked explainer must open as its own kind, from an issued id.
test("a linked spec explainer is an explainer artifact", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  const explainer = "docs/specs/2026-11-20-issue-9-docs-design-explainer.html";
  await r.commit({
    [SPEC]:
      "# Docs\n\n[Spec explainer](2026-11-20-issue-9-docs-design-explainer.html)\n",
    [explainer]: "<p>e</p>",
  });
  const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  const pages = docs.artifacts.filter((a) => a.kind !== "spec");
  assert.equal(pages.length, 1);
  const page = pages[0]!;
  assert.equal(page.kind, "explainer");
  assert.equal(page.id, id("explainer", explainer));
  assert.match(page.id, /^explainer-[0-9a-f]{12}$/);
  assert.deepEqual(page.preview, {
    kind: "page",
    url: `/files/issues/9/${fileId("explainer", explainer, "<p>e</p>")}`,
  });
  const file = await docs.file(fileOf(page));
  assert.equal(file?.body.toString("utf8"), "<p>e</p>");
});

test("pushed blobs are not drafts", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  const pushed = await r.commit({ [SPEC]: SPEC_BODY, [PLAN]: "# Plan\n" });
  r.git("update-ref", `refs/remotes/origin/${BRANCH}`, pushed);
  const first = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  const spec = byKind(first.artifacts, "spec");
  assert.equal(spec.draft, false);
  assert.equal(spec.location, `On branch ${BRANCH}`);
  assert.equal(
    spec.sourceUrl,
    `https://host/owner/repo/blob/${pushed}/docs/specs/2026-11-20-issue-9-docs-design.md`,
  );
  const local = await r.commit({ [PLAN]: "# Plan v2\n" });
  const next = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  const spec2 = byKind(next.artifacts, "spec");
  assert.equal(spec2.draft, false);
  assert.equal(spec2.commit, pushed.slice(0, 7));
  const plan = byKind(next.artifacts, "plan");
  assert.equal(plan.draft, true);
  assert.equal(plan.location, `On local branch ${BRANCH}. Not pushed yet.`);
  assert.equal(plan.commit, local.slice(0, 7));
  assert.equal(plan.sourceUrl, null);
});

test("base blobs on an unpushed branch", async (t) => {
  const r = await repo(t);
  const base = await r.commit({ [SPEC]: "# Docs\n" });
  r.git("update-ref", "refs/remotes/origin/main", base);
  r.git("checkout", "-q", "-b", BRANCH);
  await r.commit({ [PLAN]: "# Plan\n" });
  const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  const spec = byKind(docs.artifacts, "spec");
  assert.equal(spec.location, "On main");
  assert.equal(spec.draft, false);
  assert.equal(spec.commit, base.slice(0, 7));
  assert.match(spec.sourceUrl!, new RegExp(`/blob/${base}/`));
  assert.equal(
    byKind(docs.artifacts, "plan").location,
    `On local branch ${BRANCH}. Not pushed yet.`,
  );
});

test("base documents", async (t) => {
  const r = await repo(t);
  const base = await r.commit({ [SPEC]: "# Docs\n" });
  r.git("update-ref", "refs/remotes/origin/main", base);
  r.git("checkout", "-q", "--detach");
  r.git("branch", "-D", "main");
  const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  assert.deepEqual(
    docs.artifacts.map((a) => [a.kind, a.location, a.draft]),
    [["spec", "On main", false]],
  );
});

test("refuses links outside the documents", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  await r.write({ "docs/mockups/real.html": "<p>r</p>" });
  await fs.symlink("real.html", join(r.root, "docs/mockups/link.html"));
  await r.commit({
    "outside.html": "<p>o</p>",
    "docs/mockups/m.html": "<p>m</p>",
    "docs/mockups/x.md": "# x",
    [SPEC]: [
      "# Docs",
      "[a](https://x.test/a.html)",
      "[b](/abs.html)",
      "[c](../../../outside.html)",
      "[d](../mockups/m.html?x)",
      "[e](../mockups/m%2e.html)",
      "[f](../mockups/link.html)",
      "[g](../mockups/missing.html)",
      "[h](../mockups/x.md)",
      "[i](..\\mockups\\m.html)",
      "[j](../mockups)",
    ].join("\n\n"),
  });
  const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  assert.deepEqual(
    docs.artifacts.map((a) => a.kind),
    ["spec"],
  );
});

test("an in-repository link outside the doc directories is allowed", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  await r.commit({
    "docs/mockups/m.html": "<p>m</p>",
    [SPEC]: "# Docs\n\n[m](../mockups/m.html#part) [again](../mockups/m.html)",
  });
  const docs = await createIssueDocumentReader(r.input)(9, [BRANCH]);
  assert.deepEqual(
    docs.artifacts.map((a) => [a.kind, a.path, a.title]),
    [
      ["spec", SPEC, "Docs"],
      ["mockup", MOCKUP, "m"],
    ],
  );
});

test("limits", async (t) => {
  const r = await repo(t);
  const base = await r.commit({ [SPEC]: "# Small\n" });
  r.git("update-ref", "refs/remotes/origin/main", base);
  r.git("checkout", "-q", "-b", BRANCH);
  const big = "# Big\n\n[m](../mockups/m.html)\n" + "x".repeat(1024 * 1024);
  const files: Record<string, string> = {
    [SPEC]: big,
    [MOCKUP]: "<p>m</p>",
  };
  const links: string[] = [];
  for (let n = 0; n < 21; n++) {
    files[`docs/mockups/p${n}.html`] = `<p>${n}</p>`;
    links.push(`[p${n}](../mockups/p${n}.html)`);
  }
  files[PLAN] = "# Plan\n\n" + links.join("\n\n");
  await r.commit(files);
  const reader = createIssueDocumentReader(r.input);
  const docs = await reader(9, [BRANCH]);
  assert.equal(
    docs.artifacts.some((a) => a.kind === "spec"),
    false,
  );
  assert.equal(
    docs.artifacts.some((a) => a.path === MOCKUP),
    false,
  );
  assert.equal(docs.artifacts.filter((a) => a.kind === "mockup").length, 20);
  assert.equal(r.warnings.length, 1);
  await reader(9, [BRANCH]);
  assert.equal(r.warnings.length, 1, "warns once for each blob ID");
});

test("cache spans readers", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  await r.commit({ [SPEC]: SPEC_BODY, [MOCKUP]: "<p>m</p>" });
  const cache = createDocumentCache();
  await createIssueDocumentReader({ ...r.input, cache })(9, [BRANCH]);
  await createIssueDocumentReader({ ...r.input, cache })(9, [BRANCH]);
  const catFiles = r.calls.filter((c) => c.includes("cat-file"));
  assert.equal(catFiles.length, 1);
});

test("file returns only listed HTML", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", BRANCH);
  await r.commit({
    [SPEC]: SPEC_BODY,
    [PLAN]: "# Plan\n",
    [MOCKUP]: "<p>m ✓</p>",
    "docs/specs/2026-11-20-issue-10-other-design.md":
      "# Other\n\n[o](../mockups/o.html)",
    "docs/mockups/o.html": "<p>o</p>",
  });
  const reader = createIssueDocumentReader(r.input);
  const docs = await reader(9, [BRANCH]);
  const file = await docs.file(fileId("mockup", MOCKUP, "<p>m ✓</p>"));
  assert.equal(file?.contentType, "text/html; charset=utf-8");
  assert.equal(file?.body.toString("utf8"), "<p>m ✓</p>");
  for (const other of [
    "spec",
    "plan",
    "mockup-000000000000",
    fileId("mockup", "docs/mockups/o.html", "<p>o</p>"),
    "../package.json",
  ])
    assert.equal(await docs.file(other), null, other);
});

test("issue prefixes do not overlap", async (t) => {
  const r = await repo(t);
  r.git("checkout", "-q", "-b", "agent/issue-38-a");
  await r.commit({ "a.txt": "a" });
  r.git("checkout", "-q", "-b", "agent/issue-384-b");
  await r.commit({
    "docs/specs/2026-11-20-issue-38-x-design.md": "# Wrong branch\n",
  });
  r.git("update-ref", "refs/remotes/origin/agent/issue-384-b", "HEAD");
  const fingerprint = () =>
    issueRefsFingerprint({
      repoRoot: r.root,
      runner: r.input.runner,
      issue: 38,
      baseBranch: "main",
    });
  const before = await fingerprint();
  assert.notEqual(before, "refs-unavailable");
  await r.commit({ "b.txt": "b" });
  r.git("update-ref", "refs/remotes/origin/agent/issue-384-b", "HEAD");
  assert.equal(await fingerprint(), before);
  r.git("checkout", "-q", "agent/issue-38-a");
  await r.commit({ "c.txt": "c" });
  const afterOwn = await fingerprint();
  assert.notEqual(afterOwn, before);
  r.git("update-ref", "refs/remotes/origin/main", "HEAD");
  assert.notEqual(await fingerprint(), afterOwn);
  const docs = await createIssueDocumentReader(r.input)(38, [
    "agent/issue-384-b",
  ]);
  assert.equal(
    r.calls.some((c) => c.includes("refs/heads/agent/issue-384-b^{commit}")),
    false,
  );
  assert.equal(
    docs.artifacts.some((a) => a.location.startsWith("On local")),
    false,
  );
});

test("ref fingerprint never throws", async () => {
  const value = await issueRefsFingerprint({
    repoRoot: "/nonexistent",
    runner: async () => {
      throw Error("boom");
    },
    issue: 9,
    baseBranch: "main",
  });
  assert.equal(value, "refs-unavailable");
  assert.equal(
    await issueRefsFingerprint({
      repoRoot: "/nonexistent",
      runner: async () => ({ code: 128, stdout: "", stderr: "fatal" }),
      issue: 9,
      baseBranch: "main",
    }),
    "refs-unavailable",
  );
});
