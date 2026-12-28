import type { Inline, TextBlock } from "./api-types.ts";

/** A Markdown inline link, as written. Images are not links. */
export type MarkdownLink = { readonly text: string; readonly target: string };

type Token = Inline | { kind: "raw-link"; text: string; href: string };
type Scanned = { block: TextBlock; level?: number };

// Any indentation, so a fence nested in a list item is still a code block.
// The text after a backtick fence has no backticks: that is a code span.
// `(?!`)` keeps the check of the rest of the line to one pass.
const fence = /^([ \t]*)(`{3,}(?!`)(?!.*`)|~{3,})(.*)$/;
const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const thematic = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const item = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
/** A comment that starts a line can hold blank lines, as on the hosts. */
const commentStart = /^ {0,3}<!--/;
const quote = /^ {0,3}>/;
const separator =
  /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const word = /[\p{L}\p{N}]/u;

/** Where the backtick run that closes the run ending at `from` starts, or -1. */
function closingRun(source: string, from: number, length: number): number {
  const runs = /`+/g;
  runs.lastIndex = from;
  for (let m = runs.exec(source); m; m = runs.exec(source))
    if (m[0].length === length) return m.index;
  return -1;
}

/**
 * One text run without its closed HTML comments. This comes before the inline
 * parser, so marks inside a comment cannot pair with marks outside it.
 */
function withoutComments(source: string): string {
  let out = "";
  let from = 0;
  // A link target is not code, so its backticks do not start any.
  const marks = /\\[\\`<]|\]\([^\s<>()]*\)|`+|<!--/g;
  for (let m = marks.exec(source); m; m = marks.exec(source)) {
    const after = marks.lastIndex;
    if (m[0] === "\\<") {
      // The inline parser has no escape for "<".
      out += source.slice(from, m.index);
      from = m.index + 1;
    } else if (m[0][0] === "`") {
      const end = closingRun(source, after, m[0].length);
      if (end >= 0) marks.lastIndex = end + m[0].length;
    } else if (m[0] === "<!--") {
      const end = source.indexOf("-->", after);
      if (end < 0) break;
      out += source.slice(from, m.index);
      from = marks.lastIndex = end + 3;
    }
  }
  return out + source.slice(from);
}

/** Parses inline Markdown into tokens. Unclosed markers stay text. */
function tokens(source: string): Token[] {
  const out: Token[] = [];
  const push = (t: Token) => {
    const last = out.at(-1);
    if (t.kind === "text" && last?.kind === "text")
      out[out.length - 1] = { kind: "text", text: last.text + t.text };
    else out.push(t);
  };
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (c === "\\" && /[\\`*_[\]()#|!>-]/.test(source[i + 1] ?? "")) {
      push({ kind: "text", text: source[i + 1]! });
      i += 2;
      continue;
    }
    if (c === "`") {
      const run = /^`+/.exec(source.slice(i))![0];
      const end = closingRun(source, i + run.length, run.length);
      if (end > i + run.length) {
        const body = source.slice(i + run.length, end);
        push({ kind: "code", text: run.length > 1 ? body.trim() : body });
        i = end + run.length;
      } else {
        push({ kind: "text", text: run });
        i += run.length;
      }
      continue;
    }
    if (source.startsWith("**", i)) {
      const end = source.indexOf("**", i + 2);
      if (end > i + 2) {
        push({ kind: "strong", text: plain(source.slice(i + 2, end)) });
        i = end + 2;
      } else {
        push({ kind: "text", text: "**" });
        i += 2;
      }
      continue;
    }
    if ((c === "*" || c === "_") && !word.test(source[i - 1] ?? "")) {
      const end = source.indexOf(c, i + 1);
      if (
        end > i + 1 &&
        source[i + 1] !== " " &&
        !word.test(source[end + 1] ?? "")
      ) {
        push({ kind: "emphasis", text: plain(source.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    const image = c === "!" && source[i + 1] === "[";
    if (c === "[" || image) {
      const open = image ? i + 1 : i;
      const close = source.indexOf("](", open + 1);
      const end = close < 0 ? -1 : source.indexOf(")", close + 2);
      if (
        close > 0 &&
        end > 0 &&
        !source.slice(open + 1, close).includes("]")
      ) {
        const label = plain(source.slice(open + 1, close));
        const href = source.slice(close + 2, end).trim();
        if (image) push({ kind: "text", text: label });
        else push({ kind: "raw-link", text: label, href });
        i = end + 1;
        continue;
      }
    }
    push({ kind: "text", text: c });
    i++;
  }
  return out;
}

function inline(source: string): Inline[] {
  const out: Inline[] = [];
  for (const t of tokens(source)) {
    const next: Inline =
      t.kind !== "raw-link"
        ? t
        : /^https?:\/\/\S+$/i.test(t.href)
          ? { kind: "link", text: t.text, href: t.href }
          : { kind: "text", text: t.text };
    const last = out.at(-1);
    if (next.kind === "text" && last?.kind === "text")
      out[out.length - 1] = { kind: "text", text: last.text + next.text };
    else out.push(next);
  }
  return out;
}

function plain(source: string): string {
  return tokens(source)
    .map((t) => t.text)
    .join("");
}

function cells(line: string): string[] {
  const body = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  return body.split(/(?<!\\)\|/).map((cell) => plain(cell.trim()).trim());
}

/** A line without its quote marks, at most `max`, and how many it had. */
function unquote(
  line: string,
  max = Infinity,
): { text: string; depth: number } {
  const mark = / {0,3}> ?/y;
  let depth = 0;
  let from = 0;
  while (depth < max && mark.test(line)) {
    from = mark.lastIndex;
    depth++;
  }
  return { text: line.slice(from), depth };
}

function closesFence(line: string, marker: string): boolean {
  const close = line.trim();
  return close.startsWith(marker) && /^(`+|~+)$/.test(close);
}

function startsBlock(line: string): boolean {
  return (
    fence.test(line) ||
    heading.test(line) ||
    thematic.test(line) ||
    item.test(line)
  );
}

/** Scans block structure. Each text run is passed to `text` for inline parsing. */
function scan(
  source: string,
  text: (raw: string) => void,
  hide = false,
): Scanned[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: Scanned[] = [];
  let i = 0;
  const blank = (n: number) => (lines[n] ?? "").trim() === "";
  const content = (raw: string) => {
    text(raw);
    return inline(shown(raw));
  };
  const shown = (raw: string) => (hide ? withoutComments(raw) : raw);
  // After one comment that nothing closes, no later one is closed either.
  let closes = hide;
  const startsComment = (n: number) => closes && commentStart.test(lines[n]!);
  while (i < lines.length) {
    if (startsComment(i)) {
      let last = i;
      let from = lines[i]!.indexOf("<!--") + 4;
      while (last < lines.length && !lines[last]!.includes("-->", from)) {
        last++;
        from = 0;
      }
      if (last < lines.length) {
        i = last;
        lines[i] = lines[i]!.slice(lines[i]!.indexOf("-->", from) + 3);
        continue;
      }
      closes = false;
    }
    const line = lines[i]!;
    if (blank(i) || thematic.test(line)) {
      i++;
      continue;
    }
    const f = fence.exec(line);
    if (f) {
      const indent = f[1]!.length;
      const marker = f[2]!;
      const lang = f[3]!.trim().split(/\s+/)[0]?.toLowerCase();
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        if (closesFence(lines[i]!, marker)) break;
        const raw = lines[i]!;
        const lead = /^[ \t]*/.exec(raw)![0].length;
        body.push(raw.slice(Math.min(lead, indent)));
        i++;
      }
      i++;
      const text = body.join("\n");
      out.push({
        block: lang ? { kind: "code", text, lang } : { kind: "code", text },
      });
      continue;
    }
    if (quote.test(line)) {
      const quoted: string[] = [];
      // Nested quotes count as one, so quotes cannot make the scan recurse
      // deeply. A line with fewer marks can continue prose, but not code.
      let code: { marker: string; depth: number } | undefined;
      for (; i < lines.length; i++) {
        const next = lines[i]!;
        const inner = unquote(next, code?.depth);
        if (code && inner.depth < code.depth) break;
        if (inner.depth === 0) {
          if (blank(i) || startsBlock(next) || startsComment(i)) break;
        } else if (code) {
          if (closesFence(inner.text, code.marker)) code = undefined;
        } else {
          const marker = fence.exec(inner.text)?.[2];
          if (marker) code = { marker, depth: inner.depth };
        }
        quoted.push(inner.text);
      }
      // The blocks of a quote show without the quote. Its headings give no
      // title.
      for (const { block } of scan(quoted.join("\n"), text, hide))
        out.push({ block });
      continue;
    }
    const h = heading.exec(line);
    if (h) {
      out.push({
        block: { kind: "heading", content: content((h[2] ?? "").trim()) },
        level: h[1]!.length,
      });
      i++;
      continue;
    }
    if (
      line.includes("|") &&
      separator.test(lines[i + 1] ?? "") &&
      lines[i + 1]!.includes("|")
    ) {
      const rows: string[][] = [];
      text(line);
      const headers = cells(shown(line));
      i += 2;
      while (i < lines.length && !blank(i) && lines[i]!.includes("|")) {
        text(lines[i]!);
        rows.push(cells(shown(lines[i]!)));
        i++;
      }
      out.push({ block: { kind: "table", headers, rows } });
      continue;
    }
    const first = item.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]!);
      const base = first[1]!.length;
      const items: string[] = [];
      while (i < lines.length) {
        const m = item.exec(lines[i]!);
        if (m) {
          const nested = m[1]!.length > base;
          if (!nested && /\d/.test(m[2]!) !== ordered) break;
          items.push(m[3]!.trim());
        } else if (
          !blank(i) &&
          !startsBlock(lines[i]!) &&
          !lines[i]!.startsWith(">") &&
          !startsComment(i)
        ) {
          items[items.length - 1] += " " + lines[i]!.trim();
        } else if (blank(i)) {
          const next = lines[i + 1] ?? "";
          const m2 = item.exec(next);
          const continues = m2
            ? m2[1]!.length > base || /\d/.test(m2[2]!) === ordered
            : /^[ \t]{2,}\S/.test(next);
          if (!continues) break;
        } else break;
        i++;
      }
      out.push({
        block: { kind: "list", ordered, items: items.map(content) },
      });
      continue;
    }
    const parts: string[] = [];
    while (
      i < lines.length &&
      !blank(i) &&
      (parts.length === 0 ||
        !(startsBlock(lines[i]!) || quote.test(lines[i]!) || startsComment(i)))
    ) {
      parts.push(lines[i]!.trim());
      i++;
    }
    const paragraph = content(parts.join(" "));
    if (paragraph.some((c) => c.text.trim()))
      out.push({ block: { kind: "paragraph", content: paragraph } });
  }
  return out;
}

/**
 * Parses Markdown into text-safe data blocks. Raw HTML stays text, but
 * `hideComments` leaves out closed HTML comments outside code, as hosts do.
 *
 * Known limit: code by indentation, and a fence on the line of a list marker,
 * are not code here. So `hideComments` also leaves out the comments in them.
 */
export function markdownBlocks(
  source: string,
  options: { hideComments?: boolean } = {},
): readonly TextBlock[] {
  return scan(source, () => {}, options.hideComments).map((s) => s.block);
}

/** The plain text of the first level-one ATX heading, or null. */
export function markdownTitle(source: string): string | null {
  const found = scan(source, () => {}).find((s) => s.level === 1);
  if (!found || found.block.kind !== "heading") return null;
  const title = found.block.content
    .map((c) => c.text)
    .join("")
    .trim();
  return title || null;
}

/** Inline links outside code, in document order. Image targets are excluded. */
export function markdownLinks(source: string): readonly MarkdownLink[] {
  const links: MarkdownLink[] = [];
  scan(source, (raw) => {
    for (const t of tokens(raw))
      if (t.kind === "raw-link") links.push({ text: t.text, target: t.href });
  });
  return links;
}
