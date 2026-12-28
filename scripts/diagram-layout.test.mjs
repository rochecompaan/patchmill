import assert from "node:assert/strict";
import test from "node:test";
import "../skills/patchmill-design-page/assets/diagram-layout.js";

const { place, route } = globalThis.DiagramLayout;

let seed = 7;
const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
const list = (length, item) => Array.from({ length }, (_, i) => item(i));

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
  const layout = place(lanes, boxes, links);
  const row = (id) => {
    const { y, h } = layout.at[id];
    return random(2) ? y + 10 + random(h - 20) : undefined;
  };
  const paths = links.map(
    (link) =>
      route(layout, {
        ...link,
        fromY: row(link.from),
        toY: row(link.to),
        shift: [0, -7, 7, -14, 14, -21, 21][random(7)],
      }).d,
  );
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

test("a shift moves the line and its label by the same height", () => {
  const boxes = [
    { id: "a", lane: 0, w: 200, h: 80 },
    { id: "b", lane: 0, w: 200, h: 80 },
    { id: "c", lane: 1, w: 200, h: 80 },
  ];
  for (const to of ["b", "c"]) {
    const layout = place(2, boxes, [{ from: "a", to }]);
    const [up, down] = [-7, 7].map((shift) =>
      route(layout, { from: "a", to, shift }),
    );
    assert.notEqual(up.d, down.d);
    assert.equal(down.label.y - up.label.y, 14);
  }
});
