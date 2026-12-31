/*
 * The diagram of a system design page: the boxes that a system design touches, and the links
 * between them. Three views:
 *   Today     the system design before the change, with new boxes as empty outlines
 *   Proposed  the system design after the change
 *   Changes   both, with new, changed, and removed parts marked
 *
 * Usage: StructureDiagram.mount(element, { lanes, boxes, links, label,
 * explainLines }). Lanes, boxes, and links have the fields of the page data.
 */
(function () {
  const HEAD = 42,
    ROW = 19,
    PAD = 8;
  const CSS = `
.sd-bar{display:flex;flex-wrap:wrap;gap:12px 22px;align-items:center;margin-bottom:12px}
.sd-seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.sd-seg button{font:600 .82rem var(--font-ui);background:transparent;color:var(--dim);border:0;padding:7px 12px;cursor:pointer}
.sd-seg button[aria-pressed=true]{background:var(--brass);color:var(--bg)}
.sd-seg button:focus-visible{outline:2px solid var(--brass);outline-offset:-2px}
.sd-legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:.76rem;color:var(--faint)}
.sd-legend span{display:inline-flex;align-items:center;gap:5px}
.sd-scroll{overflow-x:auto;border:1px solid var(--line-soft);border-radius:10px;background:var(--bg-raise)}
svg.sd-canvas{display:block;margin:0 auto}
.sd-lane text{font:600 10px var(--font-mono);fill:var(--faint);letter-spacing:.08em}
.sd-node{cursor:pointer;outline:none;transition:opacity .2s}
.sd-box{fill:var(--panel);stroke:var(--line-hover);stroke-width:1.2}
.sd-headbg{fill:var(--panel-2)}
.sd-name{font:700 12.5px var(--font-mono);fill:var(--text)}
.sd-file{font:10px var(--font-mono);fill:var(--faint)}
.sd-kind{font:600 9.5px var(--font-mono);fill:var(--faint);letter-spacing:.06em}
.sd-badge{fill:var(--faint);font:700 9.5px var(--font-mono);letter-spacing:.06em}
.sd-m{font:11px var(--font-mono);fill:var(--dim)}
.sd-mbg{fill:transparent}
.sd-node:focus-visible .sd-box,.sd-node.sel .sd-box{stroke:var(--text);stroke-width:2.2}
.mode-changes .s-new .sd-box{stroke:var(--add);stroke-width:1.8}
.mode-changes .s-changed .sd-box{stroke:var(--brass);stroke-width:1.8}
.mode-changes .s-new .sd-badge{fill:var(--add)}
.mode-changes .s-changed .sd-badge{fill:var(--brass)}
.mode-changes .s-removed .sd-box{stroke:var(--del);stroke-width:1.8;stroke-dasharray:5 3}
.mode-changes .s-removed .sd-badge{fill:var(--del-text)}
.mode-changes .s-removed .sd-name{fill:var(--del-text);text-decoration:line-through}
.mode-changes .ms-new .sd-mbg{fill:color-mix(in srgb,var(--add) 14%,transparent)}
.mode-changes .ms-new .sd-m{fill:color-mix(in srgb,var(--add) 75%,var(--text))}
.mode-changes .ms-changed .sd-mbg{fill:color-mix(in srgb,var(--brass) 15%,transparent)}
.mode-changes .ms-changed .sd-m{fill:var(--text)}
.mode-changes .ms-removed .sd-mbg{fill:color-mix(in srgb,var(--del) 10%,transparent)}
.mode-changes .ms-removed .sd-m{fill:var(--del-text);text-decoration:line-through}
.sd-ghost .sd-box{fill:none;stroke-dasharray:4 4;stroke:var(--line)}
.sd-ghost .sd-headbg{fill:none}
.sd-ghost text{opacity:.35}
.sd-e{transition:opacity .2s}
.sd-e path{fill:none;stroke:var(--faint);stroke-width:1.3}
.sd-e.k-impl path{stroke-dasharray:7 4}
.sd-e.k-data path{stroke-dasharray:2 3}
.sd-e.k-provide path{stroke-dasharray:9 3 2 3}
.mode-changes .sd-e.s-new path{stroke:var(--add);stroke-width:1.9}
.mode-changes .sd-e.s-changed path{stroke:var(--brass);stroke-width:1.9}
.mode-changes .sd-e.s-removed path{stroke:var(--del);stroke-width:1.9}
.sd-el{font:10px var(--font-mono);fill:var(--dim);paint-order:stroke;stroke:var(--bg-raise);stroke-width:4px;stroke-linejoin:round}
.mode-changes .sd-e:not(.s-same) .sd-el{font-weight:700}
.mode-changes .sd-e.s-new .sd-el{fill:var(--add)}
.mode-changes .sd-e.s-changed .sd-el{fill:var(--brass)}
.mode-changes .sd-e.s-removed .sd-el{fill:var(--del-text);font-style:italic}
.has-sel .sd-node:not(.hl),.has-sel .sd-e:not(.hl){opacity:.14}
.sd-detail{margin-top:12px;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px;min-height:78px;font-size:.92rem}
.sd-detail h4{margin:0;font:700 .95rem var(--font-mono)}
.sd-detail .f{font:.76rem var(--font-mono);color:var(--faint);margin-left:8px}
.sd-detail p{margin:6px 0 0;color:var(--dim)}
.sd-detail ul{margin:8px 0 0;padding-left:18px;color:var(--dim);font-size:.88rem}
.sd-detail li code{color:var(--text)}
.sd-detail .hint{color:var(--faint);margin:0}
`;
  const VIEWS = { before: "Today", after: "Proposed", changes: "Changes" };
  const COLORS = {
    same: "var(--faint)",
    new: "var(--add)",
    changed: "var(--brass)",
    removed: "var(--del)",
  };
  const SIGNS = { same: " ", new: "+", changed: "~", removed: "−" };
  const LINES = {
    call: ["calls", ""],
    impl: ["implements", "7 4"],
    data: ["reads / returns", "2 3"],
    provide: ["provides", "9 3 2 3"],
  };

  const esc = (s) =>
    s
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const prose = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  const each = (items, render) => items.map(render).join("");
  /** The same rule as `rowName` in page-data.mjs. */
  const rowName = (m) => m.id ?? m.text.split(/[(:]/)[0].trim();

  function rowsFor(box, mode) {
    const rows = [];
    for (const m of box.members ?? []) {
      const row = { text: m.text, state: m.state ?? "same", name: rowName(m) };
      if (mode === "before") {
        if (row.state !== "new")
          rows.push({ ...row, text: m.before ?? m.text, state: "same" });
      } else if (mode === "after") {
        if (row.state !== "removed") rows.push({ ...row, state: "same" });
      } else {
        if (m.before) rows.push({ text: m.before, state: "removed" });
        rows.push(row);
      }
    }
    return rows;
  }

  let context;
  function textWidth(text, font) {
    context ??= document.createElement("canvas").getContext("2d");
    const family = getComputedStyle(document.documentElement)
      .getPropertyValue("--font-mono")
      .trim();
    context.font = `${font} ${family}`;
    return context.measureText(text).width;
  }

  /** The widest line in any view, so that a box keeps its size in all three. */
  function widthOf(box) {
    const rows = (box.members ?? []).flatMap((m) => [m.text, m.before ?? ""]);
    const kind = textWidth(box.kind.toUpperCase(), "600 9.5px");
    return Math.ceil(
      Math.max(
        150,
        // The kind has letter spacing, which measureText leaves out.
        textWidth(box.name, "700 12.5px") + kind + box.kind.length + 36,
        textWidth(box.file, "10px") + 88,
        ...rows.map((text) => textWidth("~ " + text, "11px") + 24),
      ),
    );
  }

  /** The width of a lane's heading, with its letter spacing. */
  const headingWidth = (lane) =>
    Math.ceil(textWidth(lane.toUpperCase(), "600 10px") + lane.length * 0.8);

  const labelText = (link, state) =>
    [SIGNS[state].trim(), link.label].filter(Boolean).join(" ");
  /** The fonts of the labels, as in the CSS above. */
  const LABEL_FONTS = {
    same: "10px",
    new: "700 10px",
    changed: "700 10px",
    removed: "italic 700 10px",
  };
  /** The widest that a link's label gets in any view, and a little space. */
  const labelWidth = (link) =>
    Math.ceil(
      Math.max(
        ...["same", link.state ?? "same"].map((state) =>
          textWidth(labelText(link, state), LABEL_FONTS[state]),
        ),
      ),
    ) + 8;

  const heightOf = (rows) => HEAD + (rows.length ? rows.length * ROW + PAD : 0);

  /** The height of a row, for the end of a link. */
  function rowY(node, name) {
    if (!name) return undefined;
    const i =
      name === "@head" ? -1 : node.rows.findIndex((r) => r.name === name);
    return i < 0 ? node.y + HEAD / 2 : node.y + HEAD + i * ROW + ROW / 2;
  }

  const stateKey = (state) =>
    `<span><svg width="14" height="10"><rect x="1" y="1" width="12" height="8" rx="2" fill="none" stroke="${COLORS[state]}" stroke-width="1.8"/></svg>${state}</span>`;
  const lineKey = (kind) => {
    const [name, dash] = LINES[kind];
    const fill = kind === "impl" ? "var(--bg-raise)" : "var(--faint)";
    return `<span><svg width="26" height="10"><path d="M1 5H19" stroke="var(--faint)" stroke-width="1.4" stroke-dasharray="${dash}"/><path d="M19 1L25 5L19 9Z" fill="${fill}" stroke="var(--faint)"/></svg>${name}</span>`;
  };
  function legend({ boxes, links, explainLines }) {
    const states = new Set(
      [...boxes, ...links].flatMap((x) => [
        x.state,
        ...(x.members ?? []).flatMap((m) => [m.state, m.before && "removed"]),
      ]),
    );
    const kinds = new Set(links.map((l) => l.kind ?? "call"));
    return (
      each(
        ["new", "changed", "removed"].filter((s) => states.has(s)),
        stateKey,
      ) +
      (explainLines
        ? each(
            Object.keys(LINES).filter((k) => kinds.has(k)),
            lineKey,
          )
        : "")
    );
  }

  const markers = (id) =>
    `<defs>${each(
      Object.entries(COLORS),
      ([state, color]) =>
        `<marker id="${id}-a-${state}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" style="fill:${color}"/></marker>` +
        `<marker id="${id}-t-${state}" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="10" markerHeight="10" orient="auto"><path d="M1,1L11,6L1,11z" style="fill:var(--bg-raise);stroke:${color};stroke-width:1.3"/></marker>`,
    )}</defs>`;

  function drawBox(node, mode, classes, selected) {
    const { x, y, w, h, rows } = node;
    const right = x + w - 10;
    const badge = node.ghost
      ? "NOT YET"
      : mode === "changes" && node.state !== "same"
        ? node.state.toUpperCase()
        : "";
    const head = rows.length
      ? `<path class="sd-headbg" d="M${x + 1},${y + 8} q0,-7 7,-7 h${w - 16} q7,0 7,7 v${HEAD - 9} h${2 - w}z"/>`
      : `<rect class="sd-headbg" x="${x + 1}" y="${y + 1}" width="${w - 2}" height="${h - 2}" rx="7"/>`;
    return `<g class="${classes}" data-id="${esc(node.id)}" tabindex="0" role="button" aria-pressed="${selected}" aria-label="${esc(`${node.kind} ${node.name}`)}">
      <rect class="sd-box" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>${head}
      <text class="sd-name" x="${x + 10}" y="${y + 18}">${esc(node.name)}</text>
      <text class="sd-file" x="${x + 10}" y="${y + 33}">${esc(node.file)}</text>
      <text class="sd-kind" x="${right}" y="${y + 16}" text-anchor="end">${esc(node.kind.toUpperCase())}</text>
      <text class="sd-badge" x="${right}" y="${y + 32}" text-anchor="end">${badge}</text>
      ${rows
        .map((row, i) => {
          const top = y + HEAD + i * ROW;
          return `<g class="ms-${row.state}"><rect class="sd-mbg" x="${x + 2}" y="${top + 1}" width="${w - 4}" height="${ROW - 2}"/><text class="sd-m" x="${x + 10}" y="${top + 13.5}">${SIGNS[row.state]} ${esc(row.text)}</text></g>`;
        })
        .join("")}
    </g>`;
  }

  function describe(node) {
    if (!node)
      return `<p class="hint">Click a box to see what it does and what it connects to.</p>`;
    const state = node.state === "same" ? "unchanged" : node.state;
    const notes = (node.members ?? []).filter((m) => m.note);
    return (
      `<h4>${esc(node.name)}<span class="f">${esc(node.kind)} · ${esc(node.file)} · ${state}</span></h4>` +
      (node.note ? `<p>${prose(node.note)}</p>` : "") +
      (notes.length
        ? `<ul>${each(notes, (m) => `<li><code>${esc(m.text)}</code>: ${prose(m.note)}</li>`)}</ul>`
        : "")
    );
  }

  let mounted = 0;
  function mount(element, data) {
    if (!document.getElementById("sd-css")) {
      const style = document.createElement("style");
      style.id = "sd-css";
      style.textContent = CSS;
      document.head.append(style);
    }
    const id = `sd${++mounted}`;
    const nodes = data.boxes.map((box) => ({
      ...box,
      lane: data.lanes.indexOf(box.lane),
    }));
    const byId = new Map(nodes.map((node) => [node.id, node]));
    let mode = "changes";
    let selected = null;

    element.classList.add("sd");
    element.innerHTML = `
      <div class="sd-bar">
        <div class="sd-seg" role="group" aria-label="Diagram view">${each(
          Object.entries(VIEWS),
          ([key, name]) => `<button data-m="${key}">${name}</button>`,
        )}</div>
        <div class="sd-legend">${legend(data)}</div>
      </div>
      <div class="sd-scroll"><svg class="sd-canvas" role="group" aria-label="${esc(data.label)}"></svg></div>
      <div class="sd-detail" aria-live="polite"></div>`;
    const svg = element.querySelector("svg.sd-canvas");
    const detail = element.querySelector(".sd-detail");

    /** Boxes keep their places in every view, so the views can be compared. */
    function place() {
      const layout = DiagramLayout.place(
        data.lanes.map(headingWidth),
        nodes.map((node) => ({
          id: node.id,
          lane: node.lane,
          w: widthOf(node),
          h: heightOf(rowsFor(node, "changes")),
        })),
        data.links,
        Math.max(0, ...data.links.map(labelWidth)),
      );
      for (const node of nodes) {
        node.ghost = mode === "before" && node.state === "new";
        node.hidden = mode === "after" && node.state === "removed";
        node.rows = node.ghost ? [] : rowsFor(node, mode);
        layout.at[node.id].h = heightOf(node.rows);
        const { x, y, w, h } = layout.at[node.id];
        Object.assign(node, { x, y, w, h });
      }
      return layout;
    }

    function drawLink(link, { d, label }) {
      const from = byId.get(link.from);
      const to = byId.get(link.to);
      const state = link.state ?? "same";
      const kind = link.kind ?? "call";
      const shown = mode === "changes" ? state : "same";
      const marker = `${id}-${kind === "impl" ? "t" : "a"}-${shown}`;
      const words = [`${from.name} to ${to.name}`, link.label, shown];
      const name = words.filter((w) => w && w !== "same").join(", ");
      const text = labelText(link, shown);
      const near = selected === link.from || selected === link.to;
      const classes = `sd-e k-${kind} s-${state}${near ? " hl" : ""}`;
      return {
        line: `<g class="${classes}" role="img" aria-label="${esc(name)}"><path d="${d}" marker-end="url(#${marker})"/></g>`,
        label: text
          ? `<g class="${classes}" aria-hidden="true"><text class="sd-el" x="${label.x}" y="${label.y - 3}" text-anchor="${label.side ? "start" : "middle"}">${esc(text)}</text></g>`
          : "",
      };
    }

    function render() {
      element.classList.toggle("mode-changes", mode === "changes");
      element.classList.toggle("has-sel", selected !== null);
      for (const button of element.querySelectorAll(".sd-seg button"))
        button.setAttribute("aria-pressed", String(button.dataset.m === mode));

      const layout = place();
      const drawn = (node) => !node.ghost && !node.hidden;
      const links = data.links.filter(
        (l) =>
          !(mode === "before" && l.state === "new") &&
          !(mode === "after" && l.state === "removed") &&
          drawn(byId.get(l.from)) &&
          drawn(byId.get(l.to)),
      );
      const near = new Set([
        selected,
        ...links
          .filter((l) => l.from === selected || l.to === selected)
          .flatMap((l) => [l.from, l.to]),
      ]);
      const routes = DiagramLayout.routes(
        layout,
        links.map(({ from, to, fromRow, toRow }) => ({
          from,
          to,
          fromY: rowY(byId.get(from), fromRow),
          toY: rowY(byId.get(to), toRow),
        })),
      );
      const paths = links.map((link, i) => drawLink(link, routes[i]));
      svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
      svg.setAttribute("width", layout.width);
      svg.setAttribute("height", layout.height);
      svg.innerHTML =
        markers(id) +
        each(
          data.lanes,
          (lane, i) =>
            `<g class="sd-lane"><text x="${layout.bands[i].x}" y="22">${esc(lane.toUpperCase())}</text></g>`,
        ) +
        each(paths, (p) => p.line) +
        each(
          nodes.filter((node) => !node.hidden),
          (node) =>
            drawBox(
              node,
              mode,
              [
                "sd-node",
                `s-${node.state}`,
                ...(node.ghost ? ["sd-ghost"] : []),
                ...(selected === node.id ? ["sel"] : []),
                ...(near.has(node.id) ? ["hl"] : []),
              ].join(" "),
              selected === node.id,
            ),
        ) +
        each(paths, (p) => p.label);
      detail.innerHTML = describe(byId.get(selected));
    }

    function select(target) {
      const picked = target.closest(".sd-node")?.dataset.id ?? null;
      selected = picked === selected ? null : picked;
      render();
      return picked;
    }
    element.querySelector(".sd-seg").addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      mode = button.dataset.m;
      render();
    });
    svg.addEventListener("click", (event) => select(event.target));
    svg.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      // Each render replaces the boxes, so focus moves to the new one.
      const picked = select(event.target);
      [...svg.querySelectorAll(".sd-node")]
        .find((node) => node.dataset.id === picked)
        ?.focus();
    });
    render();
    document.fonts?.ready.then(render);
  }

  globalThis.StructureDiagram = { mount };
})();
