import assert from "node:assert/strict";
import { test } from "node:test";
import { designPageFact } from "./design-page.ts";

const LABEL =
  "\n- Design page: the issue has the `include-design-page` label. Make a page, as the skill's Design page section says. Do not ask.";
const ASK =
  "\n- Design page: after you draft the spec, ask the maintainer once with the `patchmill_ask_design_page` tool whether to make a page, as the skill's Design page section says.";
const NONE =
  "\n- Design page: not requested. Do not make a page unless the maintainer asks for one. If the spec has a page, keep it correct, as the skill's Design page section says.";

test("the first rule that applies decides the design page request", () => {
  for (const [phase, interactive, specExists, issueLabels, expected] of [
    ["planning", true, false, ["include-design-page"], LABEL],
    ["planning", false, false, ["Include-Design-Page"], LABEL],
    ["planning", false, true, ["include-design-page"], LABEL],
    ["planning", true, false, ["bug"], ASK],
    ["planning", true, true, ["bug"], NONE],
    ["planning", false, false, ["bug"], NONE],
    ["implementation", true, false, ["include-design-page"], ""],
  ] as const)
    assert.equal(
      designPageFact({
        phase,
        interactive,
        specExists,
        issueLabels,
        label: "include-design-page",
      }),
      expected,
      JSON.stringify({ phase, interactive, specExists, issueLabels }),
    );
});
