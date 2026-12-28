/*
 * Layout for structure diagrams. Pure: sizes in, positions and paths out.
 * Boxes fill their lane, and lines run only in the gutters between lanes and
 * the gaps between boxes, so a line never passes behind a box.
 */
(function () {
  const MARGIN = 20,
    TOP = 44,
    GAP = 46,
    GUTTER = 96;

  /**
   * lanes: the width of each heading. boxes: [{ id, lane, w, h }], in order from
   * the top. label: the width of the widest label, which must fit in a gutter.
   */
  function place(lanes, boxes, links, label = 0) {
    const gutter = Math.max(GUTTER, label);
    const columns = lanes.map((_, i) => boxes.filter((b) => b.lane === i));
    const height = (c) => c.reduce((sum, b) => sum + b.h, 0);
    const tallest = Math.max(
      ...columns.map((c) => height(c) + GAP * Math.max(0, c.length - 1)),
    );
    const at = Object.create(null),
      bands = [];
    let x = MARGIN;
    for (const [i, column] of columns.entries()) {
      const w = Math.max(150, lanes[i], ...column.map((b) => b.w));
      // A short lane spreads out a little, then sits in the middle.
      const gap =
        column.length < 2
          ? 0
          : Math.min(GAP * 2, (tallest - height(column)) / (column.length - 1));
      let y = TOP + (tallest - height(column) - gap * (column.length - 1)) / 2;
      for (const b of column) {
        at[b.id] = { x, y, w, h: b.h, lane: b.lane };
        y += b.h + gap;
      }
      bands.push({ x, w });
      x += w + gutter;
    }
    const last = lanes.length - 1;
    const loops = links.some(
      (l) => at[l.from].lane === last && at[l.to].lane === last,
    );
    return {
      at,
      bands,
      gutter,
      width: x - gutter + (loops ? gutter : 0) + MARGIN,
      height: TOP + tallest + GAP,
    };
  }

  /** The free heights in a lane: above, between, and below its boxes. */
  function gaps(layout, lane) {
    const boxes = Object.values(layout.at)
      .filter((b) => b.lane === lane)
      .sort((a, b) => a.y - b.y);
    if (!boxes.length) return [];
    const end = boxes.at(-1);
    return [
      boxes[0].y - 10,
      ...boxes.slice(1).map((b, i) => (boxes[i].y + boxes[i].h + b.y) / 2),
      end.y + end.h + 16,
    ];
  }

  /** The middle of the curve moves by `shift`. Its ends stay. */
  const curve = (a, b, shift, mid = (a.x + b.x) / 2) => {
    const pull = shift / 0.75;
    return `C${mid},${a.y + pull} ${mid},${b.y + pull} ${b.x},${b.y}`;
  };

  /**
   * from, to: box ids. fromY, toY: heights of a row, or undefined.
   * shift: moves the line and its label, to keep links with the same ends apart.
   */
  function route(layout, link) {
    const shift = link.shift ?? 0;
    const A = layout.at[link.from],
      B = layout.at[link.to];
    const ay = link.fromY ?? A.y + A.h / 2,
      by = link.toY ?? B.y + B.h / 2;
    if (A.lane === B.lane) {
      const between = Object.values(layout.at).some(
        (b) =>
          b.lane === A.lane &&
          b.y > Math.min(A.y, B.y) &&
          b.y < Math.max(A.y, B.y),
      );
      const boxesOnly = link.fromY === undefined && link.toY === undefined;
      if (!between && !shift && boxesOnly) {
        const x = A.x + A.w / 2,
          down = B.y > A.y;
        const y1 = down ? A.y + A.h : A.y,
          y2 = down ? B.y : B.y + B.h;
        return {
          d: `M${x},${y1} L${x},${y2}`,
          label: { x: x + 8, y: (y1 + y2) / 2 + 6, side: true },
        };
      }
      const x = A.x + A.w,
        loop = curve(
          { x, y: ay },
          { x, y: by },
          shift,
          x + layout.gutter * 0.7,
        );
      return {
        d: `M${x},${ay} ${loop}`,
        label: { x: x + layout.gutter / 2, y: (ay + by) / 2 + shift },
      };
    }
    const right = B.lane > A.lane,
      step = right ? 1 : -1;
    const points = [{ x: right ? A.x + A.w : A.x, y: ay }];
    for (let lane = A.lane + step; lane !== B.lane; lane += step) {
      const band = layout.bands[lane];
      const share = (lane - A.lane) / (B.lane - A.lane);
      const wanted = ay + (by - ay) * share;
      const free = gaps(layout, lane);
      // The space above a lane's first box is only 10 high.
      const aside = Math.max(-8, Math.min(8, shift / 2));
      const y =
        aside +
        (free.length
          ? free.reduce((p, q) =>
              Math.abs(q - wanted) < Math.abs(p - wanted) ? q : p,
            )
          : wanted);
      points.push(
        { x: right ? band.x : band.x + band.w, y },
        { x: right ? band.x + band.w : band.x, y },
      );
    }
    points.push({ x: right ? B.x : B.x + B.w, y: by });
    let d = `M${points[0].x},${points[0].y} `;
    for (let i = 1; i < points.length; i++)
      d +=
        i % 2
          ? curve(points[i - 1], points[i], i === 1 ? shift : 0) + " "
          : `L${points[i].x},${points[i].y} `;
    return {
      d: d.trim(),
      label: {
        x: (points[0].x + points[1].x) / 2,
        y: (points[0].y + points[1].y) / 2 + shift,
      },
    };
  }

  /** The height that a label needs. The gutter is as wide as the widest one. */
  const LABEL = 14;
  const near = (a, b, distance) => Math.abs(a - b) < distance;

  /**
   * Routes for all links. A link takes the first height where its line and its
   * label are clear of the earlier links between the same two boxes.
   */
  function routes(layout, links) {
    const middle = (id) => layout.at[id].y + layout.at[id].h / 2;
    const width = layout.gutter;
    const placed = [];
    for (const link of links) {
      const height = {
        [link.from]: link.fromY ?? middle(link.from),
        [link.to]: link.toY ?? middle(link.to),
      };
      const beside = placed.filter(
        (p) => link.from in p.height && link.to in p.height,
      );
      const at = (shift) => {
        const { d, label } = route(layout, { ...link, shift });
        const left = label.side ? label.x : label.x - width / 2;
        return { d, label, left, shift, height };
      };
      const clear = (r) =>
        r.label.y >= LABEL &&
        r.label.y <= layout.height &&
        !beside.some(
          (p) =>
            (near(p.left, r.left, width) &&
              near(p.label.y, r.label.y, LABEL)) ||
            (near(p.shift, r.shift, LABEL) &&
              Object.keys(height).every((id) =>
                near(p.height[id], height[id], LABEL),
              )),
        );
      const tries = [at(0)];
      for (let shift = 7; shift <= 98; shift += 7)
        tries.push(at(shift), at(-shift));
      placed.push(tries.find(clear) ?? tries[0]);
    }
    return placed.map(({ d, label }) => ({ d, label }));
  }

  globalThis.DiagramLayout = { place, route, routes };
})();
