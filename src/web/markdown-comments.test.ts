import assert from "node:assert/strict";
import { test } from "node:test";
import type { TextBlock } from "./api-types.ts";
import { markdownBlocks } from "./markdown-blocks.ts";

/** One short line for each block; code spans are in brackets. */
function outline(block: TextBlock): string {
  const text = (content: readonly { kind: string; text: string }[]) =>
    content.map((c) => (c.kind === "code" ? `[${c.text}]` : c.text)).join("");
  if (block.kind === "code") return `code: ${block.text}`;
  if (block.kind === "list")
    return `list: ${block.items.map(text).join(" / ")}`;
  if (block.kind === "table")
    return `table: ${[block.headers, ...block.rows].flat().join(" / ")}`;
  return `${block.kind}: ${text(block.content)}`;
}

for (const [name, source, expected] of [
  ["a marker alone", "<!-- m -->\n\nHi", ["paragraph: Hi"]],
  ["a marker before text", "<!-- m -->Hi", ["paragraph: Hi"]],
  [
    "blank lines in a comment",
    "a\n<!-- x\n\n# y\n-->\nb",
    ["paragraph: a", "paragraph: b"],
  ],
  ["a comment in a line", "a <!-- x\ny -->b", ["paragraph: a b"]],
  ["a comment in strong text", "**a<!-- x -->**", ["paragraph: a"]],
  ["a comment in a table", "| a<!-- x --> |\n| - |\n| b |", ["table: a / b"]],
  [
    "formatting marks in a comment",
    "**bold <!-- private ** stuff --> still** *a <!-- * --> b*",
    ["paragraph: bold  still a  b"],
  ],
  [
    "a link in a comment",
    "[a <!-- ](x) --> b](https://c.d)",
    ["paragraph: a  b"],
  ],
  [
    "a backtick in a link target",
    "[a](https://c.d/`e) <!-- x -->b `",
    ["paragraph: a b `"],
  ],
  [
    "a bar in a comment",
    "| a <!-- x | y --> | b |\n| - | - |\n| c | <!-- | -->d |",
    ["table: a / b / c / d"],
  ],
  ["a backtick in a comment", "a <!-- ` --> b ` c", ["paragraph: a  b ` c"]],
  ["an open comment", "a <!-- x", ["paragraph: a <!-- x"]],
  [
    "an open comment first",
    "<!-- x\n\nb",
    ["paragraph: <!-- x", "paragraph: b"],
  ],
  ["an escaped comment", "a \\<!-- x -->", ["paragraph: a <!-- x -->"]],
  ["a code span", "`<!-- a -->` <!-- b -->c", ["paragraph: [<!-- a -->] c"]],
  [
    "a code span on two lines",
    "`a\n<!-- b -->`",
    ["paragraph: `a", "paragraph: `"],
  ],
  [
    "a fence",
    "```\n<!-- a -->\n```\n<!-- b -->c",
    ["code: <!-- a -->", "paragraph: c"],
  ],
  ["an open fence", "~~~\n<!-- a -->", ["code: <!-- a -->"]],
  [
    "a fence in a quote",
    "> ~~~html\n> <!-- a -->\n> ~~~\n<!-- b -->c",
    ["code: <!-- a -->", "paragraph: c"],
  ],
  ["an escaped backtick", "a \\` <!-- b -->c ` d", ["paragraph: a ` c ` d"]],
  [
    "a backtick before a heading",
    "a ` b\n# c <!-- d -->` e",
    ["paragraph: a ` b", "heading: c ` e"],
  ],
  [
    "a backtick in a heading",
    "# a ` b\n<!-- c -->d ` e",
    ["heading: a ` b", "paragraph: d ` e"],
  ],
  [
    "a backtick in a list item",
    "- a ` b\n- <!-- c -->d ` e",
    ["list: a ` b / d ` e"],
  ],
  [
    "a backtick before a quote",
    "a ` b\n> <!-- c -->d ` e",
    ["paragraph: a ` b", "paragraph: d ` e"],
  ],
  [
    "a list before a quote",
    "- a ` b\n> <!-- c -->d ` e",
    ["list: a ` b", "paragraph: d ` e"],
  ],
  [
    "a span of three backticks",
    "```a```\n\n<!-- b -->c",
    ["paragraph: [a]", "paragraph: c"],
  ],
  [
    "Windows line ends",
    "# a\r\n<!-- b\r\n\r\n-->\r\nc",
    ["heading: a", "paragraph: c"],
  ],
] as const)
  test(`hidden comments: ${name}`, () =>
    assert.deepEqual(
      markdownBlocks(source, { hideComments: true }).map(outline),
      expected,
    ));

test("comments stay visible unless a caller hides them", () => {
  assert.deepEqual(markdownBlocks("a <!-- x -->\n\n<!-- y -->").map(outline), [
    "paragraph: a <!-- x -->",
    "paragraph: <!-- y -->",
  ]);
});

test("deep quotes, open comments and long backtick runs stay cheap", () => {
  for (const source of [
    "> ".repeat(30_000) + "a",
    ">     ".repeat(10_000) + "a",
    "<!--\n".repeat(13_000),
    "`".repeat(60_000) + "a`",
    "a" + "`".repeat(60_000) + "b`",
  ]) {
    const start = performance.now();
    assert.equal(markdownBlocks(source, { hideComments: true }).length, 1);
    assert.ok(performance.now() - start < 1000);
  }
});
