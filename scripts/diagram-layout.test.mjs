import assert from "node:assert/strict";
import test from "node:test";
import "../skills/patchmill-system-design-page/assets/diagram-layout.js";

const { place, routes } = globalThis.DiagramLayout;

let seed = 7;
const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
const list = (length, item) => Array.from({ length }, (_, i) => item(i));
const headings = (lanes) => list(lanes, () => 40);

const diagrams = list(500, () => {
  const lanes = 1 + random(4);
  const count = 2 + random(13);
  const boxes = list(count, (i) => ({
    id: `b${i}`,
    lane: random(lanes),
    w: 150 + random(281),
    h: 42 + random(11) * 19,
  }));
  const links = list(random(21), () => ({
    from: `b${random(count)}`,
    to: `b${random(count)}`,
  })).filter((link) => link.from !== link.to);
  const layout = place(headings(lanes), boxes, links);
  const row = (id) => {
    const { y, h } = layout.at[id];
    return random(2) ? y + 10 + random(h - 20) : undefined;
  };
  const paths = routes(
    layout,
    links.map((link) => ({
      ...link,
      fromY: row(link.from),
      toY: row(link.to),
    })),
  ).map((r) => r.d);
  return { lanes, boxes, layout, paths };
});

/** 50 points on each part of a path made of M, L, and C commands. */
function sample(d) {
  const tokens = d.match(/[MLC]|-?[\d.]+/g);
  const points = [];
  let last;
  while (tokens.length) {
    const command = tokens.shift();
    const next = () => [Number(tokens.shift()), Number(tokens.shift())];
    if (command === "M") {
      last = next();
      continue;
    }
    const start = last;
    const controls = command === "C" ? [next(), next()] : [];
    const end = next();
    // A straight line is a curve with its controls on its ends.
    const [a, b] = controls.length ? controls : [start, end];
    for (let i = 0; i < 50; i++) {
      const u = i / 49;
      const v = 1 - u;
      points.push(
        [0, 1].map(
          (k) =>
            v ** 3 * start[k] +
            3 * v * v * u * a[k] +
            3 * v * u * u * b[k] +
            u ** 3 * end[k],
        ),
      );
    }
    last = end;
  }
  return points;
}

const inside = (b, x, y, edge) =>
  x > b.x + edge &&
  x < b.x + b.w - edge &&
  y > b.y + edge &&
  y < b.y + b.h - edge;

test("no line passes behind a box or leaves the canvas", () => {
  for (const { layout, paths } of diagrams) {
    const boxes = Object.values(layout.at);
    for (const path of paths)
      for (const [x, y] of sample(path)) {
        assert.ok(!boxes.some((b) => inside(b, x, y, 1)), path);
        assert.ok(
          x >= 0 && y >= 0 && x <= layout.width && y <= layout.height,
          path,
        );
      }
  }
});

test("boxes in one lane keep their order and do not overlap", () => {
  for (const { lanes, boxes, layout } of diagrams)
    for (let lane = 0; lane < lanes; lane++) {
      const column = boxes
        .filter((b) => b.lane === lane)
        .map((b) => layout.at[b.id]);
      for (const [i, lower] of column.slice(1).entries()) {
        const upper = column[i];
        assert.ok(lower.y >= upper.y + upper.h + 40);
      }
    }
});

// Rows of two links can differ in name, but be drawn at almost one height.
test("links between two boxes have room for their labels", () => {
  const pairs = list(500, () => {
    const lanes = 1 + random(4);
    const size = () => ({ w: 150, h: 42 + random(3) * 27 });
    const boxes = [
      { id: "a", lane: 0, ...size() },
      ...list(random(3), (i) => ({
        id: `m${i}`,
        lane: random(lanes),
        ...size(),
      })),
      { id: "b", lane: lanes - 1, ...size() },
    ];
    const ends = list(6, () => (random(2) ? ["a", "b"] : ["b", "a"]));
    const layout = place(headings(lanes), boxes, [{ from: "a", to: "b" }]);
    const row = (id) =>
      [undefined, layout.at[id].y + 21, layout.at[id].y + layout.at[id].h - 21][
        random(3)
      ];
    const links = ends.map(([from, to]) => ({
      from,
      to,
      fromY: row(from),
      toY: row(to),
    }));
    return { layout, drawn: routes(layout, links) };
  });
  const left = (label) => (label.side ? label.x : label.x - 48);
  for (const { layout, drawn } of pairs) {
    assert.equal(new Set(drawn.map((r) => r.d)).size, 6);
    for (const [i, { label }] of drawn.entries()) {
      assert.ok(label.y >= 14 && label.y <= layout.height, String(label.y));
      for (const { label: other } of drawn.slice(0, i))
        assert.ok(
          Math.abs(left(label) - left(other)) >= 96 ||
            Math.abs(label.y - other.y) >= 14,
        );
    }
  }
});

test("two links on one line move apart, also in opposite directions", () => {
  const boxes = ["a", "m", "b"].map((id, lane) => ({
    id,
    lane,
    w: 150,
    h: 42,
  }));
  const layout = place(headings(3), boxes, []);
  const [there, back] = routes(layout, [
    { from: "a", to: "b" },
    { from: "b", to: "a", fromY: layout.at.b.y + 21 },
  ]);
  // Both cross the middle column. They must not share that part.
  const height = (r) => Number(/L[\d.]+,([\d.]+)/.exec(r.d)[1]);
  assert.ok(Math.abs(height(there) - height(back)) >= 7);
});
