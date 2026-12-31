import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  pageChanges,
  pageProblems,
} from "../skills/patchmill-system-design-page/scripts/page-data.mjs";
import {
  readPageData,
  renderPage,
} from "../skills/patchmill-system-design-page/scripts/render-page.mjs";

const skill = new URL(
  "../skills/patchmill-system-design-page/",
  import.meta.url,
);
const exampleText = fs.readFileSync(
  new URL("references/example.json", skill),
  "utf8",
);
const example = () => JSON.parse(exampleText);

test("the example is valid", () => {
  assert.deepEqual(pageProblems(example()), []);
});

test("problems are named together", () => {
  const d = example();
  delete d.summary;
  d.system.links[0].to = "nowhere";
  d.system.links[1].toRow = "missing";
  d.system.boxes[0].lane = "Nowhere";
  d.files[0].state = "same";
  d.extra = 1;
  d.decisions = Array(6).fill(d.decisions[0]);
  const text = pageProblems(d).join("\n");
  for (const path of [
    "summary",
    "system.links[0].to",
    "system.links[1].toRow",
    "system.boxes[0].lane",
    "files[0].state",
    "extra",
    "decisions",
  ])
    assert.match(text, new RegExp(`^${RegExp.escape(path)}(?![\\w.[])`, "m"));
});

test("a signature that is split over rows is refused", () => {
  const d = example();
  const [m] = d.system.boxes[0].members;
  const problems = (text) => {
    m.text = text;
    return pageProblems(d).filter((p) => p.includes("members[0].text"));
  };
  for (const part of ["run(deps: {", "host: Host })", ")run("])
    assert.equal(problems(part).length, 1, part);
  assert.deepEqual(problems("run(deps: { … }): (a: string[]) => void"), []);
});

test("a repeated name is refused, because changes are matched by name", () => {
  const d = example();
  d.system.boxes[1].id = d.system.boxes[0].id;
  d.system.boxes[2].members.push(d.system.boxes[2].members[0]);
  d.files.push(d.files[0]);
  d.rules.rows.push(d.rules.rows[0]);
  const text = pageProblems(d).join("\n");
  for (const path of [
    "system.boxes[1].id",
    `system.boxes[2].members[${d.system.boxes[2].members.length - 1}]`,
    `files[${d.files.length - 1}].path`,
    `rules.rows[${d.rules.rows.length - 1}].situation`,
  ])
    assert.match(text, new RegExp(`^${RegExp.escape(path)}(?![\\w.[])`, "m"));
});

test("data of the wrong shape is a problem, not a crash", () => {
  for (const value of [null, [], "text", 7])
    assert.notDeepEqual(pageProblems(value), []);
  for (const key of Object.keys(example()))
    for (const value of [null, [], {}, "", 7, [null], { boxes: [null] }]) {
      const d = { ...example(), [key]: value };
      if (key === "issue" && (value === null || value === 7)) continue;
      assert.match(
        pageProblems(d).join("\n"),
        new RegExp(`^${key}\\b`, "m"),
        `${key}: ${JSON.stringify(value)}`,
      );
    }
});

test("data survives the page, and text cannot become markup", () => {
  const d = example();
  d.title = "</script><img src=x> <!-- & `code`";
  const html = renderPage(d, null);
  assert.deepEqual(readPageData(html), { data: d, approved: null });
  assert.doesNotMatch(html, /<img/);
});

test("changes since approval cover each kind of entry", () => {
  const approved = example();
  const d = example();
  d.system.boxes[0].members.push({ text: "stop(): void", state: "new" });
  d.system.boxes[1].members[0].text += ": Promise<void>";
  d.system.links.pop();
  d.rules.gaps.pop();
  d.files[0].state = "changed";
  d.files[1].why = "Only the wording differs";
  assert.deepEqual(
    pageChanges(approved, d).map((c) => `${c.tab} ${c.change}`),
    [
      "system added",
      "system changed",
      "system removed",
      "rules removed",
      "files changed",
    ],
  );
  d.rules = { none: "No rule changes." };
  const entries =
    approved.rules.rows.length +
    approved.rules.same.length +
    approved.rules.gaps.length;
  const rules = (from, to) =>
    pageChanges(from, to).filter((c) => c.tab === "rules");
  assert.equal(rules(approved, d).length, entries);
  assert.deepEqual(
    new Set(rules(d, approved).map((c) => c.change)),
    new Set(["added"]),
  );
  assert.equal(rules(d, approved).length, entries);
});

test("changes since approval cover each of several links between two boxes", () => {
  const approved = example();
  const [link] = approved.domain.links;
  approved.domain.links.push({ ...link, label: "notifies" });
  assert.deepEqual(pageProblems(approved), []);
  const changes = (edit) => {
    const d = structuredClone(approved);
    edit(d.domain.links);
    return pageChanges(approved, d).map((c) => `${c.change} ${c.text}`);
  };
  const ends = "Run attempt → Usage recorded";
  assert.deepEqual(
    changes((links) => links.pop()),
    [`removed ${ends} (notifies)`],
  );
  assert.deepEqual(
    changes((links) => (links.at(-1).label = "owns")),
    [`changed ${ends} (owns)`],
  );
  // Two renamed links have no old name to pair them by.
  assert.deepEqual(
    changes((links) => {
      links.find((l) => l.label === link.label).label = "keeps";
      links.at(-1).label = "owns";
    }),
    [
      `added ${ends} (keeps)`,
      `added ${ends} (owns)`,
      `removed ${ends} (${link.label})`,
      `removed ${ends} (notifies)`,
    ],
  );
  // Their kinds tell them apart.
  const mixed = structuredClone(approved);
  mixed.domain.links.at(-1).kind = "impl";
  const both = structuredClone(mixed);
  both.domain.links.find((l) => l.label === link.label).label = "keeps";
  both.domain.links.at(-1).label = "owns";
  assert.deepEqual(
    pageChanges(mixed, both).map((c) => c.change),
    ["changed", "changed"],
  );
  // So do their labels, when the kinds change.
  const kinds = structuredClone(mixed);
  kinds.domain.links.find((l) => l.label === link.label).kind = "provide";
  kinds.domain.links.at(-1).kind = "data";
  assert.deepEqual(
    pageChanges(mixed, kinds).map((c) => c.change),
    ["changed", "changed"],
  );
  const single = example();
  single.domain.links[1].label = "owns";
  assert.equal(pageChanges(example(), single)[0]?.change, "changed");

  approved.domain.links.push({ ...link });
  assert.match(pageProblems(approved).join(), /^domain\.links\[6\] repeats/);
});

test("a domain tab without a diagram needs a term", () => {
  const d = example();
  d.domain = { say: "Words", terms: [] };
  assert.match(pageProblems(d).join(), /^domain\.terms\b/);
});

test("a member cannot take the name of the box's title row", () => {
  const d = example();
  d.system.boxes[0].members[0].id = "@head";
  assert.match(
    pageProblems(d).join("\n"),
    /^system\.boxes\[0\]\.members\[0\]/m,
  );
});

test("a new or removed box lists its signatures too", () => {
  const approved = example();
  const d = example();
  d.system.boxes.push({
    id: "audit",
    lane: d.system.lanes[0],
    name: "Audit log",
    file: "audit.ts",
    kind: "module",
    state: "new",
    members: [
      { text: "record(): void", state: "new" },
      { text: "replay(): void", state: "new" },
    ],
  });
  assert.deepEqual(pageProblems(d), []);
  const list = (from, to) =>
    pageChanges(from, to).map((c) => `${c.change} ${c.text}`);
  const texts = [
    "Audit log (audit.ts)",
    "Audit log: record(): void",
    "Audit log: replay(): void",
  ];
  assert.deepEqual(
    list(approved, d),
    texts.map((t) => `added ${t}`),
  );
  assert.deepEqual(
    list(d, approved),
    texts.map((t) => `removed ${t}`),
  );
  const none = { ...d, system: { none: "Nothing changes." } };
  for (const t of texts) {
    assert.ok(list(d, none).includes(`removed ${t}`));
    assert.ok(list(none, d).includes(`added ${t}`));
  }
});

test("a changed link is listed with its rows and kind", () => {
  const approved = example();
  const box = (id, name, members) => ({
    id,
    lane: approved.system.lanes[0],
    name,
    file: `${id}.ts`,
    kind: "module",
    state: "same",
    members,
  });
  approved.system.boxes = [
    box("a", "Handler", [
      { text: "load(id): Row" },
      { text: "save(row): void" },
      { id: "saveAll", text: "save(rows): void" },
    ]),
    box("b", "Store", [{ text: "get(id): Row" }, { text: "put(row): void" }]),
  ];
  approved.system.links = [];
  const d = structuredClone(approved);
  const link = (fromRow, toRow, more) => ({
    from: "a",
    fromRow,
    to: "b",
    toRow,
    state: "new",
    ...more,
  });
  d.system.links = [
    link("load", "get"),
    link("load", "get", { kind: "data" }),
    link("save", "put", { label: "one" }),
    link("saveAll", "put", { label: "all", kind: "impl" }),
    link("@head", "@head"),
  ];
  assert.deepEqual(pageProblems(d), []);
  const texts = [
    "Handler.load → Store.get",
    "Handler.load → Store.get (reads / returns)",
    "Handler.save → Store.put (one)",
    "Handler.save(rows): void → Store.put (all, implements)",
    "Handler → Store",
  ];
  const list = (from, to) => pageChanges(from, to).map((c) => c.text);
  assert.deepEqual(list(approved, d), texts);
  // A removed link can end at a row that only the approved page has.
  const none = { ...d, system: { none: "Nothing changes." } };
  for (const text of texts) assert.ok(list(d, none).includes(text), text);
});

test("a removed entry has the names that were approved", () => {
  const approved = example();
  const box = (id, name, member) => ({
    id,
    lane: approved.system.lanes[0],
    name,
    file: `${id}.ts`,
    kind: "module",
    state: "same",
    members: [{ id: "one", text: member }, { text: "gone(): void" }],
  });
  approved.system.boxes = [box("a", "A", "save()"), box("b", "B", "write()")];
  approved.system.links = [
    { from: "a", fromRow: "one", to: "b", toRow: "one", label: "persist" },
  ];
  const d = structuredClone(approved);
  d.system.boxes[0].name = "Archive";
  d.system.boxes[0].members = [{ id: "one", text: "archive()" }];
  d.system.links = [];
  assert.deepEqual(pageProblems(d), []);
  assert.deepEqual(
    pageChanges(approved, d).map((c) => `${c.change} ${c.text}`),
    [
      "changed Archive (a.ts)",
      "changed Archive: archive()",
      "removed A: gone(): void",
      "removed A.save() → B.write() (persist)",
    ],
  );
});

test("a changed member needs its old text", () => {
  const d = example();
  const box = d.system.boxes.findIndex((b) => b.members?.some((m) => m.before));
  const member = d.system.boxes[box].members.findIndex((m) => m.before);
  const problem = new RegExp(
    `^system\\.boxes\\[${box}\\]\\.members\\[${member}\\]\\.before `,
    "m",
  );
  const { text } = d.system.boxes[box].members[member];
  for (const before of [undefined, text]) {
    if (before) d.system.boxes[box].members[member].before = before;
    else delete d.system.boxes[box].members[member].before;
    assert.match(pageProblems(d).join("\n"), problem);
  }
});

test("a member of a new or removed box has the state of its box", () => {
  for (const state of ["new", "removed"]) {
    const d = example();
    d.system.links = [];
    const box = d.system.boxes[0];
    box.state = state;
    box.members = [{ text: "purge(): void", state }];
    assert.deepEqual(pageProblems(d), []);
    for (const other of ["new", "removed", "changed", "same", undefined]) {
      if (other === state) continue;
      box.members[0].state = other;
      assert.match(
        pageProblems(d).join("\n"),
        new RegExp(
          `^system\\.boxes\\[0\\]\\.members\\[0\\]\\.state must be "${state}"`,
          "m",
        ),
      );
    }
  }
});

test("a link end of the wrong type does not hide the other problems", () => {
  const d = example();
  d.title = "";
  d.system.links[0].from = { toString: 1 };
  const text = pageProblems(d).join("\n");
  assert.match(text, /^title\b/m);
  assert.match(text, /^system\.links\[0\]\.from\b/m);
});

test("every tab can become empty after approval, and back", () => {
  const d = example();
  for (const tab of ["system", "domain", "rules", "decisions"])
    d[tab] = { none: "Nothing changes." };
  assert.deepEqual(pageProblems(d), []);
  for (const [approved, data] of [
    [example(), d],
    [d, example()],
  ]) {
    const html = renderPage(data, approved);
    assert.deepEqual(readPageData(html), { data, approved });
    assert.deepEqual(
      new Set(pageChanges(approved, data).map((c) => c.tab)),
      new Set(["system", "domain", "rules", "decisions"]),
    );
  }
});

/** Run the command in a temporary directory that holds `files`. */
function workspace(t, files) {
  const cwd = fs.mkdtempSync(join(tmpdir(), "system-design-page-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const [name, value] of Object.entries(files))
    fs.writeFileSync(join(cwd, name), value);
  return {
    read: (name) => fs.readFileSync(join(cwd, name), "utf8"),
    names: () => fs.readdirSync(cwd).sort(),
    write: (name, value) => fs.writeFileSync(join(cwd, name), value),
    run: (...args) =>
      spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("scripts/system-design-page.mjs", skill)),
          ...args,
        ],
        { cwd, encoding: "utf8" },
      ),
  };
}

test("invalid data exits 1 and leaves the page unchanged", (t) => {
  const bad = example();
  delete bad.summary;
  bad.files[0].state = "same";
  const w = workspace(t, {
    "bad.json": JSON.stringify(bad),
    "broken.json": "{",
    "page.html": "before",
  });
  const result = w.run("build", "bad.json", "page.html");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^summary\b/m);
  assert.match(result.stderr, /^files\[0\]\.state\b/m);
  assert.equal(w.run("build", "broken.json", "page.html").status, 1);
  assert.equal(w.read("page.html"), "before");
  assert.deepEqual(w.names(), ["bad.json", "broken.json", "page.html"]);
});

test("a page keeps its approved data until a new approval", (t) => {
  const version = (title) => ({ ...example(), title });
  const w = workspace(t, {
    "one.json": JSON.stringify(version("One")),
    "two.json": JSON.stringify(version("Two")),
    "three.json": JSON.stringify(version("Three")),
  });
  const build = (...args) => {
    const result = w.run("build", ...args);
    assert.equal(result.status, 0, result.stderr);
    return readPageData(w.read(args[1]));
  };
  assert.equal(build("one.json", "page.html").approved, null);
  w.write("approved.html", w.read("page.html"));
  const second = build("two.json", "page.html", "--approved", "approved.html");
  assert.equal(second.approved.title, "One");
  const third = build("three.json", "page.html");
  assert.equal(third.data.title, "Three");
  assert.equal(third.approved.title, "One");
  w.write("approved.html", w.read("page.html"));
  const fourth = build("two.json", "page.html", "--approved", "approved.html");
  assert.equal(fourth.approved.title, "Three");
});

test("the approved page of another issue is refused", (t) => {
  const other = { ...example(), issue: 9 };
  const w = workspace(t, {
    "own.json": exampleText,
    "other.json": JSON.stringify(other),
  });
  assert.equal(w.run("build", "other.json", "other.html").status, 0);
  const result = w.run(
    "build",
    "own.json",
    "page.html",
    "--approved",
    "other.html",
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^other\.html: .*#9/);
  assert.ok(!w.names().includes("page.html"));
});

test("a page that was copied from another issue keeps no approved version", (t) => {
  const w = workspace(t, {
    "own.json": exampleText,
    "other.json": JSON.stringify({ ...example(), issue: 9 }),
  });
  assert.equal(w.run("build", "other.json", "approved.html").status, 0);
  const other = ["build", "other.json", "page.html"];
  assert.equal(w.run(...other, "--approved", "approved.html").status, 0);
  const before = w.read("page.html");
  const result = w.run("build", "own.json", "page.html");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^page\.html: .*#9/);
  assert.equal(w.read("page.html"), before);
});

test("a design keeps its approved version when it gets an issue number", (t) => {
  const w = workspace(t, {
    "draft.json": JSON.stringify({ ...example(), issue: null }),
    "issue.json": exampleText,
  });
  assert.equal(w.run("build", "draft.json", "approved.html").status, 0);
  const draft = ["build", "draft.json", "page.html"];
  assert.equal(w.run(...draft, "--approved", "approved.html").status, 0);
  const result = w.run("build", "issue.json", "page.html");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readPageData(w.read("page.html")).approved.issue, null);

  // From here the page belongs to that issue, also under another spec name.
  w.write("other.json", JSON.stringify({ ...example(), issue: 9 }));
  const other = w.run("build", "other.json", "page.html");
  assert.equal(other.status, 1);
  assert.match(other.stderr, /^page\.html: .*#9/);
  const spec = "docs/specs/2026-12-20-renamed-design.md";
  w.write("renamed.json", JSON.stringify({ ...example(), spec }));
  const renamed = w.run("build", "renamed.json", "page.html");
  assert.equal(renamed.status, 0, renamed.stderr);
});

test("data prints what build accepts", (t) => {
  const w = workspace(t, { "one.json": exampleText });
  assert.equal(w.run("build", "one.json", "page.html").status, 0);
  const printed = w.run("data", "page.html");
  assert.equal(printed.status, 0, printed.stderr);
  assert.deepEqual(JSON.parse(printed.stdout), example());
  w.write("two.json", printed.stdout);
  assert.equal(w.run("build", "two.json", "two.html").status, 0);
  assert.equal(w.read("two.html"), w.read("page.html"));
});

test("a link cannot be drawn to a row or box that its view does not have", () => {
  const problems = (edit) => {
    const d = example();
    d.system.boxes.push(
      {
        id: "x",
        lane: d.system.lanes[0],
        name: "x",
        file: "x.ts",
        kind: "module",
        state: "changed",
        members: [
          { text: "now()" },
          { text: "future()", state: "new" },
          { text: "past()", state: "removed" },
        ],
      },
      {
        id: "y",
        lane: d.system.lanes[1],
        name: "y",
        file: "y.ts",
        kind: "module",
        state: "new",
      },
    );
    const link = { from: d.system.boxes[0].id, to: "x", ...edit };
    d.system.links.push(link);
    return pageProblems(d).join("\n");
  };
  assert.equal(problems({ toRow: "now" }), "");
  assert.match(
    problems({ toRow: "future" }),
    /links\[\d+\]\.state must be "new"/,
  );
  assert.equal(problems({ toRow: "future", state: "new" }), "");
  assert.match(
    problems({ toRow: "past" }),
    /links\[\d+\]\.state must be "removed"/,
  );
  assert.equal(problems({ toRow: "past", state: "removed" }), "");
  assert.match(problems({ to: "y" }), /links\[\d+\]\.state must be "new"/);
});

test("only a few links fit between the same two boxes", () => {
  const d = example();
  const [a, b] = d.system.boxes;
  const link = (label, row) => ({
    from: a.id,
    to: b.id,
    label,
    state: "new",
    ...row,
  });
  d.system.links = ["1", "2", "3", "4", "5"].map((label) => link(label));
  d.system.links.push(link("6", { fromRow: "@head" }));
  assert.deepEqual(pageProblems(d), []);
  d.system.links.push({ from: b.id, to: a.id, label: "7", state: "new" });
  assert.match(pageProblems(d).join(), /^system\.links\[6\] .*the limit is 6/);
});
