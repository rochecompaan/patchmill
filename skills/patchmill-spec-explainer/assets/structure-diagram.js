/*
 * Structure diagram for change explainers.
 *
 * Shows only the classes, modules, functions, and types that a spec touches,
 * and the relations between them. Three views:
 *   before  — the code before the change (new parts shown as empty outlines)
 *   after   — the code after the change
 *   changes — both, coloured: new (green), changed (brass), removed (red)
 *
 * Usage: StructureDiagram.mount(element, data). Data:
 *   width, height, label                           canvas size and accessible name
 *   start?: before | after | changes               first view (default changes)
 *   views?: { before?, after?, changes? }          button names, e.g. for an
 *                                                   unbuilt spec: Today / Proposed
 *   hint?                                          text shown before a box is picked
 *   lanes: [{ x, w, label }]                       optional column backdrops
 *   nodes: [{ id, kind, name, file, x, y, s, note, members: [
 *            { t, k?, s?, b?, note? } ] }]          s: new | changed | same | removed
 *                                                   b: text before the change
 *   edges: [{ from, fm?, to, tm?, kind, s?, label?, b? }]
 *            kind: call | impl | data | provide; fm/tm: member key or "@head"
 *
 * Edges use lx / ly to nudge a label. assemble.mjs inlines this file.
 */
(function () {
  const HEAD = 42,
    ROW = 19,
    PAD = 8,
    CH = 6.7;
  const CSS = `
.sd-bar{display:flex;flex-wrap:wrap;gap:12px 22px;align-items:center;margin-bottom:12px}
.sd-seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.sd-seg button{font:600 .82rem var(--font-ui);background:transparent;color:var(--dim);border:0;padding:7px 12px;cursor:pointer}
.sd-seg button[aria-pressed=true]{background:var(--brass);color:#15110b}
.sd-seg button:focus-visible{outline:2px solid var(--brass);outline-offset:-2px}
.sd-legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:.76rem;color:var(--faint)}
.sd-legend span{display:inline-flex;align-items:center;gap:5px}
.sd-scroll{overflow-x:auto;border:1px solid var(--line-soft);border-radius:10px;background:var(--bg-raise)}
svg.sd-canvas{display:block;width:100%;min-width:900px;height:auto}
.sd-lane rect{fill:color-mix(in srgb,var(--panel) 35%,transparent);stroke:var(--line);stroke-dasharray:3 5}
.sd-lane text{font:600 10px var(--font-mono);fill:var(--faint);letter-spacing:.08em}
.sd-node{cursor:pointer;outline:none;transition:opacity .2s}
.sd-box{fill:var(--panel);stroke:var(--line-hover,#3b4048);stroke-width:1.2}
.sd-headbg{fill:var(--panel-2)}
.sd-name{font:700 12.5px var(--font-mono);fill:var(--text)}
.sd-file{font:10px var(--font-mono);fill:var(--faint)}
.sd-kind{font:600 9.5px var(--font-mono);fill:var(--faint);letter-spacing:.06em}
.sd-badge{font:700 9.5px var(--font-mono);letter-spacing:.06em}
.sd-m{font:11px var(--font-mono);fill:var(--dim)}
.sd-mbg{fill:transparent}
.sd-node:focus-visible .sd-box,.sd-node.sel .sd-box{stroke:var(--text);stroke-width:2.2}
.mode-changes .s-new .sd-box{stroke:var(--add);stroke-width:1.8}
.mode-changes .s-changed .sd-box{stroke:var(--brass);stroke-width:1.8}
.mode-changes .s-new .sd-badge{fill:var(--add)}
.mode-changes .s-changed .sd-badge{fill:var(--brass)}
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
  const esc = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const keyOf = (m) => m.k ?? (m.t.match(/^[A-Za-z_.$]+/) || [m.t])[0];
  const COLORS = {
    same: "var(--faint)",
    new: "var(--add)",
    changed: "var(--brass)",
    removed: "var(--del)",
  };
  let uid = 0;

  function injectCss() {
    if (document.getElementById("sd-css")) return;
    const s = document.createElement("style");
    s.id = "sd-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function rowsFor(n, mode) {
    const out = [];
    for (const m of n.members || []) {
      const s = m.s || "same";
      if (mode === "before") {
        if (s === "new") continue;
        out.push({ ...m, t: m.b ?? m.t, s: "same", k: keyOf(m) });
      } else if (mode === "after") {
        if (s === "removed") continue;
        out.push({ ...m, s: "same", k: keyOf(m) });
      } else {
        if (m.b) out.push({ t: m.b, s: "removed", k: "__before" });
        out.push({ ...m, s, k: keyOf(m) });
      }
    }
    return out;
  }

  let ctx;
  function textWidth(text, font) {
    ctx ||= document.createElement("canvas").getContext("2d");
    const mono =
      getComputedStyle(document.documentElement)
        .getPropertyValue("--font-mono")
        .trim() || "monospace";
    ctx.font = `${font} ${mono}`;
    return ctx.measureText(text).width;
  }

  function widthOf(n) {
    if (n.w) return n.w;
    const texts = (n.members || []).flatMap((m) => [m.t, m.b || ""]);
    return Math.ceil(
      Math.max(
        150,
        textWidth(n.name, "700 12.5px") + 92,
        textWidth(n.file || "", "10px") + 88,
        ...texts.map((t) => textWidth("~ " + t, "11px") + 24),
      ),
    );
  }

  function anchor(N, mk, O) {
    let y = N.y + N.h / 2,
      member = false;
    if (mk === "@head") {
      y = N.y + 21;
      member = true;
    } else if (mk) {
      const i = N.rows.findIndex((r) => r.k === mk);
      if (i >= 0) {
        y = N.y + HEAD + i * ROW + ROW / 2;
        member = true;
      }
    }
    const right = N.x + N.w;
    if (O.x >= right + 12) return { x: right, y, dx: 1, dy: 0 };
    if (O.x + O.w <= N.x - 12) return { x: N.x, y, dx: -1, dy: 0 };
    if (member) return { x: right, y, dx: 1, dy: 0 };
    return O.y > N.y
      ? { x: N.x + N.w / 2, y: N.y + N.h, dx: 0, dy: 1 }
      : { x: N.x + N.w / 2, y: N.y, dx: 0, dy: -1 };
  }

  function bez(a, b) {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const k = Math.max(34, Math.min(170, d * 0.45));
    const c1 = { x: a.x + a.dx * k, y: a.y + a.dy * k };
    const c2 = { x: b.x + b.dx * k, y: b.y + b.dy * k };
    const at = (t) => {
      const u = 1 - t;
      return {
        x:
          u * u * u * a.x +
          3 * u * u * t * c1.x +
          3 * u * t * t * c2.x +
          t * t * t * b.x,
        y:
          u * u * u * a.y +
          3 * u * u * t * c1.y +
          3 * u * t * t * c2.y +
          t * t * t * b.y,
      };
    };
    return {
      d: `M${a.x},${a.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${b.x},${b.y}`,
      mid: at(0.5),
    };
  }

  function mount(el, data) {
    injectCss();
    const id = "sd" + ++uid;
    let mode = data.start || "changes",
      sel = null;
    el.classList.add("sd");
    el.innerHTML = `
      <div class="sd-bar">
        <div class="sd-seg" role="group" aria-label="Diagram view">
          ${["before", "after", "changes"].map((m) => `<button data-m="${m}">${esc(data.views?.[m] ?? m[0].toUpperCase() + m.slice(1))}</button>`).join("")}
        </div>
        <div class="sd-legend">
          <span><svg width="14" height="10"><rect x="1" y="1" width="12" height="8" rx="2" fill="none" stroke="var(--add)" stroke-width="1.8"/></svg>new</span>
          <span><svg width="14" height="10"><rect x="1" y="1" width="12" height="8" rx="2" fill="none" stroke="var(--brass)" stroke-width="1.8"/></svg>changed</span>
          <span><svg width="14" height="10"><rect x="1" y="1" width="12" height="8" rx="2" fill="none" stroke="var(--del)" stroke-width="1.8"/></svg>removed</span>
          <span><svg width="26" height="10"><path d="M1 5H20" stroke="var(--faint)" stroke-width="1.4"/><path d="M19 1L25 5L19 9Z" fill="var(--faint)"/></svg>calls</span>
          <span><svg width="26" height="10"><path d="M1 5H18" stroke="var(--faint)" stroke-width="1.4" stroke-dasharray="7 4"/><path d="M18 1L25 5L18 9Z" fill="var(--bg-raise)" stroke="var(--faint)"/></svg>implements</span>
          <span><svg width="26" height="10"><path d="M1 5H20" stroke="var(--faint)" stroke-width="1.4" stroke-dasharray="2 3"/><path d="M19 1L25 5L19 9Z" fill="var(--faint)"/></svg>reads / returns</span>
          <span><svg width="26" height="10"><path d="M1 5H20" stroke="var(--faint)" stroke-width="1.4" stroke-dasharray="9 3 2 3"/><path d="M19 1L25 5L19 9Z" fill="var(--faint)"/></svg>provides</span>
        </div>
      </div>
      <div class="sd-scroll"><svg class="sd-canvas" viewBox="0 0 ${data.width} ${data.height}" role="group" aria-label="${esc(data.label || "Structure diagram")}"></svg></div>
      <div class="sd-detail" aria-live="polite"></div>`;
    const svg = el.querySelector("svg.sd-canvas");
    const detail = el.querySelector(".sd-detail");
    const byId = Object.fromEntries(data.nodes.map((n) => [n.id, { ...n }]));

    function markers() {
      return `<defs>${Object.entries(COLORS)
        .map(
          ([s, c]) => `
        <marker id="${id}-a-${s}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" style="fill:${c}"/></marker>
        <marker id="${id}-t-${s}" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><path d="M1,1L11,6L1,11z" style="fill:var(--bg-raise);stroke:${c};stroke-width:1.3"/></marker>`,
        )
        .join("")}</defs>`;
    }

    function render() {
      el.classList.toggle("mode-changes", mode === "changes");
      el.querySelectorAll(".sd-seg button").forEach((b) =>
        b.setAttribute("aria-pressed", b.dataset.m === mode),
      );
      const ghost = new Set();
      for (const n of Object.values(byId)) {
        n.w = widthOf(n);
        n.ghost = mode === "before" && n.s === "new";
        n.hidden = mode === "after" && n.s === "removed";
        if (n.ghost || n.hidden) ghost.add(n.id);
        n.rows = n.ghost ? [] : rowsFor(n, mode);
        n.h = HEAD + n.rows.length * ROW + (n.rows.length ? PAD : 0);
      }
      const edges = data.edges.filter((e) => {
        const s = e.s || "same";
        if (mode === "before" && s === "new") return false;
        if (mode === "after" && s === "removed") return false;
        return !ghost.has(e.from) && !ghost.has(e.to);
      });
      const near = new Set(sel ? [sel] : []);
      edges.forEach((e) => {
        if (e.from === sel) near.add(e.to);
        if (e.to === sel) near.add(e.from);
      });

      let h = markers(),
        labels = "";
      for (const l of data.lanes || [])
        h += `<g class="sd-lane"><rect x="${l.x}" y="8" width="${l.w}" height="${data.height - 16}" rx="10"/><text x="${l.x + 12}" y="26">${esc(l.label.toUpperCase())}</text></g>`;

      for (const e of edges) {
        const A = byId[e.from],
          B = byId[e.to];
        const a = anchor(A, e.fm, B),
          b = anchor(B, e.tm, A);
        const { d, mid } = bez(a, b);
        const s = mode === "changes" ? e.s || "same" : "same";
        const mk = `${id}-${e.kind === "impl" ? "t" : "a"}-${s}`;
        const label = mode === "before" ? (e.b ?? e.label) : e.label;
        const hl = sel && (e.from === sel || e.to === sel) ? "hl" : "";
        const ec = `sd-e k-${e.kind || "call"} s-${e.s || "same"} ${hl}`;
        h += `<g class="${ec}"><path d="${d}" marker-end="url(#${mk})"/></g>`;
        if (label)
          labels += `<g class="${ec}"><text class="sd-el" x="${mid.x + (e.lx || 0)}" y="${mid.y + (e.ly || 0) - 3}" text-anchor="middle">${esc(label)}</text></g>`;
      }

      for (const n of Object.values(byId)) {
        if (n.hidden) continue;
        const cls = [
          "sd-node",
          `s-${n.s || "same"}`,
          n.ghost ? "sd-ghost" : "",
          sel === n.id ? "sel" : "",
          near.has(n.id) ? "hl" : "",
        ].join(" ");
        const badge =
          mode === "changes" && (n.s === "new" || n.s === "changed")
            ? n.s.toUpperCase()
            : n.ghost
              ? "NOT YET"
              : "";
        h += `<g class="${cls}" data-id="${n.id}" tabindex="0" role="button" aria-pressed="${sel === n.id}" aria-label="${esc(n.kind + " " + n.name)}">
          <rect class="sd-box" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8"/>
          <path class="sd-headbg" d="M${n.x + 1},${n.y + 8} q0,-7 7,-7 h${n.w - 16} q7,0 7,7 v${HEAD - 9} h${-(n.w - 2)}z"/>
          <text class="sd-name" x="${n.x + 10}" y="${n.y + 18}">${esc(n.name)}</text>
          <text class="sd-file" x="${n.x + 10}" y="${n.y + 33}">${esc(n.file || "")}</text>
          <text class="sd-kind" x="${n.x + n.w - 10}" y="${n.y + 16}" text-anchor="end">${esc(n.kind.toUpperCase())}</text>
          ${badge ? `<text class="sd-badge" x="${n.x + n.w - 10}" y="${n.y + 32}" text-anchor="end" style="fill:${n.ghost ? "var(--faint)" : ""}">${badge}</text>` : ""}
          ${n.rows
            .map((r, i) => {
              const y = n.y + HEAD + i * ROW;
              const mark =
                mode === "changes"
                  ? { new: "+", changed: "~", removed: "−" }[r.s] || " "
                  : " ";
              return `<g class="ms-${r.s}"><rect class="sd-mbg" x="${n.x + 2}" y="${y + 1}" width="${n.w - 4}" height="${ROW - 2}"/><text class="sd-m" x="${n.x + 10}" y="${y + 13.5}">${mark} ${esc(r.t)}</text></g>`;
            })
            .join("")}
        </g>`;
      }
      svg.innerHTML = h + labels;
      el.classList.toggle("has-sel", !!sel);
      showDetail();
    }

    function showDetail() {
      if (!sel) {
        detail.innerHTML = `<p class="hint">${esc(data.hint || "Click a box to see what it does in this change and to highlight its relations. Click the background to clear.")}</p>`;
        return;
      }
      const n = byId[sel];
      const notes = (n.members || []).filter((m) => m.note);
      const state = {
        new: "new",
        changed: "changed",
        same: "unchanged",
        removed: "removed",
      }[n.s || "same"];
      detail.innerHTML = `<h4>${esc(n.name)}<span class="f">${esc(n.kind)} · ${esc(n.file || "")} · ${state}</span></h4>
        ${n.note ? `<p>${esc(n.note)}</p>` : ""}
        ${notes.length ? `<ul>${notes.map((m) => `<li><code>${esc(m.t)}</code>: ${esc(m.note)}</li>`).join("")}</ul>` : ""}`;
    }

    el.querySelector(".sd-seg").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (b) {
        mode = b.dataset.m;
        render();
      }
    });
    svg.addEventListener("click", (e) => {
      const g = e.target.closest(".sd-node");
      sel = g && g.dataset.id !== sel ? g.dataset.id : null;
      render();
    });
    svg.addEventListener("keydown", (e) => {
      const g = e.target.closest(".sd-node");
      if (g && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        sel = g.dataset.id !== sel ? g.dataset.id : null;
        render();
        svg
          .querySelector(`.sd-node[data-id="${sel || g.dataset.id}"]`)
          ?.focus();
      }
    });
    render();
    document.fonts?.ready.then(render);
    return {
      setMode: (m) => {
        mode = m;
        render();
      },
      select: (s) => {
        sel = s;
        render();
      },
    };
  }

  window.StructureDiagram = { mount };
})();
