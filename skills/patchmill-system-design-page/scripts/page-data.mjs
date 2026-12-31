/** Checks the data of a system design page, and compares two versions of it. */

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A check takes a value and its path, and returns a list of problems. */
const text =
  (limit = 180) =>
  (value, path) => {
    if (typeof value !== "string" || !value.trim())
      return [`${path} must be text`];
    return value.length > limit
      ? [`${path} has ${value.length} characters; the limit is ${limit}`]
      : [];
  };

const oneOf =
  (...values) =>
  (value, path) =>
    values.includes(value) ? [] : [`${path} must be ${values.join(", ")}`];

const list =
  (item, max = Infinity, min = 0) =>
  (value, path) => {
    if (!Array.isArray(value)) return [`${path} must be a list`];
    const problems = value.flatMap((x, i) => item(x, `${path}[${i}]`));
    if (value.length > max)
      problems.unshift(
        `${path} has ${value.length} items; the limit is ${max}`,
      );
    if (value.length < min) problems.unshift(`${path} must not be empty`);
    return problems;
  };

/** The name of an optional field ends in "?". */
const object = (fields) => (value, path) => {
  if (!isObject(value)) return [`${path || "the data"} must be an object`];
  const at = (key) => (path ? `${path}.${key}` : key);
  const known = Object.entries(fields).map(([name, check]) => ({
    key: name.replace("?", ""),
    optional: name.endsWith("?"),
    check,
  }));
  return [
    ...known.flatMap(({ key, optional, check }) => {
      if (Object.hasOwn(value, key)) return check(value[key], at(key));
      return optional ? [] : [`${at(key)} is missing`];
    }),
    ...Object.keys(value)
      .filter((key) => !known.some((field) => field.key === key))
      .map((key) => `${at(key)} is not a known field`),
  ];
};

const orNone = (check) => (value, path) =>
  isObject(value) && Object.hasOwn(value, "none")
    ? object({ none: text() })(value, path)
    : check(value, path);

const state = oneOf("new", "changed", "removed", "same");
const change = oneOf("new", "changed", "removed");

/** Each row is one member. A part of a signature would look like another one. */
const signature = (value, path) => {
  const problems = text(60)(value, path);
  if (problems.length) return problems;
  const open = [];
  const pairs = { ")": "(", "]": "[", "}": "{" };
  for (const c of value)
    if ("([{".includes(c)) open.push(c);
    else if (pairs[c] && open.pop() !== pairs[c]) return [split(path)];
  return open.length ? [split(path)] : [];
};
const split = (path) =>
  `${path} has unmatched brackets; put the whole member in one row, and shorten it with …`;

const member = object({
  text: signature,
  "before?": signature,
  "state?": state,
  "note?": text(),
  "id?": text(),
});

const box = object({
  id: text(),
  lane: text(),
  kind: text(),
  name: text(),
  file: text(),
  state,
  "note?": text(),
  "members?": list(member, 10),
});

const link = object({
  from: text(),
  "fromRow?": text(),
  to: text(),
  "toRow?": text(),
  "kind?": oneOf("call", "impl", "data", "provide"),
  "state?": state,
  "label?": text(14),
});

const diagram = {
  lanes: list(text(), 4, 1),
  boxes: list(box, 14, 1),
  links: list(link, 20),
};
const term = object({ term: text(), state: change, meaning: text() });

/** The domain has a diagram, a table of terms, or both. */
const domain = (value, path) => {
  const drawn =
    isObject(value) &&
    Object.keys(diagram).some((k) => Object.hasOwn(value, k));
  return object({
    say: text(240),
    ...(drawn
      ? { ...diagram, "terms?": list(term, 8) }
      : { terms: list(term, 8, 1) }),
  })(value, path);
};

const page = object({
  issue: (value, path) =>
    value === null || (Number.isInteger(value) && value > 0)
      ? []
      : [`${path} must be an issue number or null`],
  title: text(),
  summary: text(240),
  spec: text(),
  base: text(),
  system: orNone(object({ say: text(240), ...diagram })),
  domain: orNone(domain),
  rules: orNone(
    object({
      rows: list(
        object({ situation: text(), today: text(), proposed: text() }),
        12,
        1,
      ),
      same: list(text(), 5),
      gaps: list(text(), 5),
    }),
  ),
  files: list(object({ state: change, path: text(), why: text() }), 40, 1),
  "otherFiles?": text(),
  decisions: orNone(
    list(object({ decision: text(), insteadOf: text(), why: text() }), 5, 1),
  ),
});

/** The name of a member's row, which links use. */
export const rowName = (m) => m.id ?? m.text.split(/[(:]/)[0].trim();

/** How the list of changes names a kind of link. A call needs no name. */
const KIND_NAMES = {
  impl: "implements",
  data: "reads / returns",
  provide: "provides",
};

/** What tells apart several links between the same two rows. */
const linkEnds = (l) => JSON.stringify([l.from, l.fromRow, l.to, l.toRow]);
const linkKind = (l) => JSON.stringify([linkEnds(l), l.kind ?? "call"]);
const linkLabel = (l) => JSON.stringify([linkEnds(l), "", l.label ?? null]);
const linkName = (l) => JSON.stringify([linkKind(l), l.label ?? null]);

/** Entries of the right type, with their paths. The checks above name others. */
const entries = (value, path, type = "object") =>
  (Array.isArray(value) ? value : [])
    .map((item, i) => ({ item, path: `${path}[${i}]` }))
    .filter(({ item }) =>
      type === "object" ? isObject(item) : typeof item === type,
    );

/** `named` holds { name, path }. Entries without a usable name are skipped. */
function repeats(named) {
  const seen = new Set();
  return named.flatMap(({ name, path }) => {
    if (typeof name !== "string") return [];
    if (seen.has(name)) return [`${path} repeats ${JSON.stringify(name)}`];
    seen.add(name);
    return [];
  });
}

const repeated = (value, key, path) =>
  repeats(
    entries(value, path).map((x) => ({
      name: x.item[key],
      path: `${x.path}.${key}`,
    })),
  );

function diagramProblems(value, path) {
  const lanes = entries(value.lanes, `${path}.lanes`, "string");
  const boxes = entries(value.boxes, `${path}.boxes`).map((x) => ({
    ...x,
    members: entries(x.item.members, `${x.path}.members`)
      .filter(({ item }) => typeof (item.id ?? item.text) === "string")
      .map((m) => ({ ...m, name: rowName(m.item) })),
  }));
  const problems = [
    ...repeats(lanes.map((x) => ({ name: x.item, path: x.path }))),
    ...repeated(value.boxes, "id", `${path}.boxes`),
  ];
  for (const { item, path: at, members } of boxes) {
    if (
      typeof item.lane === "string" &&
      !lanes.some((lane) => lane.item === item.lane)
    )
      problems.push(`${at}.lane is not in lanes: ${JSON.stringify(item.lane)}`);
    problems.push(...repeats(members));
    for (const m of members) {
      if (m.name === "@head")
        problems.push(`${m.path} has the name of the box's title, "@head"`);
      if (m.item.before !== undefined && m.item.state !== "changed")
        problems.push(`${m.path}.before needs the state "changed"`);
      if (
        m.item.state === "changed" &&
        (m.item.before ?? m.item.text) === m.item.text
      )
        problems.push(
          `${m.path}.before must be the old text; if the text stays, use the state "same" and a note`,
        );
      // Today has no part of a new box, and Proposed has none of a removed one.
      if (
        ["new", "removed"].includes(item.state) &&
        m.item.state !== item.state
      )
        problems.push(`${m.path}.state must be "${item.state}", like its box`);
    }
  }
  const links = entries(value.links, `${path}.links`);
  const linked = new Set();
  const between = new Map();
  for (const { item, path: at } of links) {
    const name = linkName(item);
    if (linked.has(name)) problems.push(`${at} repeats another link`);
    linked.add(name);
    // The smallest diagram has room for this many labels.
    const ends = JSON.stringify(
      [item.from, item.to].map((id) => JSON.stringify(id)).sort(),
    );
    between.set(ends, (between.get(ends) ?? 0) + 1);
    if (between.get(ends) === 7)
      problems.push(
        `${at} is one too many between the same two boxes; the limit is 6`,
      );
    for (const end of ["from", "to"]) {
      const id = item[end];
      const row = item[`${end}Row`];
      if (typeof id !== "string") continue;
      const box = boxes.find((x) => x.item.id === id);
      const member = box?.members.find((m) => m.name === row);
      // Today has nothing new, and Proposed has nothing that is removed.
      for (const only of ["new", "removed"])
        if (
          [box, member].some((x) => x?.item.state === only) &&
          item.state !== only
        )
          problems.push(
            `${at}.state must be "${only}", like its ${end} end, ${JSON.stringify(member?.name ?? id)}`,
          );
      if (!box)
        problems.push(`${at}.${end} names no box: ${JSON.stringify(id)}`);
      else if (typeof row === "string" && row !== "@head" && !member)
        problems.push(
          `${at}.${end}Row names no member of ${id}: ${JSON.stringify(row)}`,
        );
    }
    if (typeof item.from === "string" && item.from === item.to)
      problems.push(`${at} joins a box to itself`);
  }
  return problems;
}

/** Every problem in the data. Each one starts with the path of its field. */
export function pageProblems(data) {
  const problems = page(data, "");
  if (!isObject(data)) return problems;
  for (const tab of ["system", "domain"])
    if (isObject(data[tab])) problems.push(...diagramProblems(data[tab], tab));
  return [
    ...problems,
    ...repeated(data.domain?.terms, "term", "domain.terms"),
    ...repeated(data.rules?.rows, "situation", "rules.rows"),
    ...repeated(data.files, "path", "files"),
    ...repeated(data.decisions, "decision", "decisions"),
  ];
}

/**
 * What changed between the approved data and the current data. Wording, such as
 * notes and reasons, does not count.
 * @returns {{ tab: string, change: "added"|"changed"|"removed", text: string }[]}
 */
export function pageChanges(approved, data) {
  const changes = [];
  const defaults = { state: "same", kind: "call" };
  /**
   * `name` pairs the entries, and `fields` are what makes one different.
   * `label` also gets the page that has the entry, for the names of other ones.
   */
  const compare = (tab, was = [], now = [], name, fields, label) => {
    const old = new Map(was.map((x) => [name(x), x]));
    const current = new Map(now.map((x) => [name(x), x]));
    const content = (x) =>
      JSON.stringify(fields.map((k) => x[k] ?? defaults[k] ?? null));
    const add = (change, x, side) =>
      changes.push({ tab, change, text: label(x, side) });
    for (const [key, x] of current)
      if (!old.has(key)) add("added", x, data);
      else if (content(old.get(key)) !== content(x)) add("changed", x, data);
    for (const [key, x] of old)
      if (!current.has(key)) add("removed", x, approved);
  };
  for (const tab of ["system", "domain"]) {
    const was = approved[tab].boxes ?? [];
    const now = data[tab].boxes ?? [];
    compare(
      tab,
      was,
      now,
      (b) => b.id,
      ["name", "file", "kind", "state"],
      (b) => `${b.name} (${b.file})`,
    );
    const boxOf = (side, id) =>
      (side[tab].boxes ?? []).find((b) => b.id === id);
    // A new or removed box has no members on the other side.
    for (const id of new Set([...now, ...was].map((b) => b.id)))
      compare(
        tab,
        was.find((b) => b.id === id)?.members,
        now.find((b) => b.id === id)?.members,
        rowName,
        ["text", "before", "state"],
        (m, side) => `${boxOf(side, id).name}: ${m.text}`,
      );
    /** An end of a link: the box, and the row when the link names one. */
    const endName = (side, id, row) => {
      const box = boxOf(side, id);
      const member = box.members?.find((m) => rowName(m) === row);
      if (!member) return box.name;
      // Rows with an id can have the same short name.
      return `${box.name}.${member.id ? member.text : row}`;
    };
    const links = [approved[tab].links ?? [], data[tab].links ?? []];
    // A changed link pairs with the only one left between the same rows that has
    // its label, or else its kind, or else with the only one left.
    const pair = new Map();
    let rest = links;
    for (const key of [linkName, linkLabel, linkKind, linkEnds]) {
      for (const l of rest.flat())
        if (
          rest.every((all) => all.filter((x) => key(x) === key(l)).length === 1)
        )
          pair.set(l, key(l));
      rest = rest.map((all) => all.filter((l) => !pair.has(l)));
    }
    compare(
      tab,
      ...links,
      (l) => pair.get(l) ?? linkName(l),
      ["kind", "state", "label"],
      (l, side) => {
        const more = [l.label, KIND_NAMES[l.kind]].filter(Boolean).join(", ");
        const ends = `${endName(side, l.from, l.fromRow)} → ${endName(side, l.to, l.toRow)}`;
        return more ? `${ends} (${more})` : ends;
      },
    );
  }
  const by = (key) => (x) => x[key];
  const itself = (x) => x;
  compare(
    "domain",
    approved.domain.terms,
    data.domain.terms,
    by("term"),
    ["state", "meaning"],
    by("term"),
  );
  compare(
    "rules",
    approved.rules.rows,
    data.rules.rows,
    by("situation"),
    ["today", "proposed"],
    by("situation"),
  );
  for (const key of ["same", "gaps"])
    compare("rules", approved.rules[key], data.rules[key], itself, [], itself);
  compare(
    "files",
    approved.files,
    data.files,
    by("path"),
    ["state"],
    by("path"),
  );
  const choices = (page) =>
    Array.isArray(page.decisions) ? page.decisions : [];
  compare(
    "decisions",
    choices(approved),
    choices(data),
    by("decision"),
    ["insteadOf"],
    by("decision"),
  );
  return changes;
}
