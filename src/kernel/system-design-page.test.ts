import assert from "node:assert/strict";
import { test } from "node:test";
import { systemDesignPageFact } from "./system-design-page.ts";

const LABEL =
  "\n- System design page: the issue has the `include-system-design-page` label. Make a page, as the skill's System design page section says. Do not ask.";
const ASK =
  "\n- System design page: after you draft the spec, ask the maintainer once with the `patchmill_ask_system_design_page` tool whether to make a page, as the skill's System design page section says.";
const NONE =
  "\n- System design page: not requested. Do not make a page unless the maintainer asks for one. If the spec has a page, keep it correct, as the skill's System design page section says.";

test("the first rule that applies decides the system design page request", () => {
  for (const [phase, interactive, specExists, issueLabels, expected] of [
    ["planning", true, false, ["include-system-design-page"], LABEL],
    ["planning", false, false, ["Include-System-Design-Page"], LABEL],
    ["planning", false, true, ["include-system-design-page"], LABEL],
    ["planning", true, false, ["bug"], ASK],
    ["planning", true, true, ["bug"], NONE],
    ["planning", false, false, ["bug"], NONE],
    ["implementation", true, false, ["include-system-design-page"], ""],
  ] as const)
    assert.equal(
      systemDesignPageFact({
        phase,
        interactive,
        specExists,
        issueLabels,
        label: "include-system-design-page",
      }),
      expected,
      JSON.stringify({ phase, interactive, specExists, issueLabels }),
    );
});
