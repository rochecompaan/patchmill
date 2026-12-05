import assert from "node:assert/strict";
import { test } from "node:test";
import {
  specExplainerFact,
  specExplainerRequest,
  type SpecExplainerRequest,
} from "./spec-explainer.ts";

const F_LABEL =
  "\n- Spec explainer: the issue has the `spec-explainer` label. Make an explainer for each spec that you write or materially revise, as the skill's Spec explainer section says. Do not ask.";
const F_ASK =
  "\n- Spec explainer: ask the maintainer with the `patchmill_ask_spec_explainer` tool whether they want an explainer for each spec that you write or materially revise, as the skill's Spec explainer section says.";

// A wrong request makes a page nobody asked for, or skips an opted-in page.
for (const [name, input, request] of [
  [
    "implementation with the label",
    {
      phase: "implementation",
      interactive: true,
      issueLabels: ["spec-explainer"],
    },
    "none",
  ],
  [
    "interactive planning with the label",
    { phase: "planning", interactive: true, issueLabels: ["spec-explainer"] },
    "label",
  ],
  [
    "unattended planning with the label",
    { phase: "planning", interactive: false, issueLabels: ["spec-explainer"] },
    "label",
  ],
  [
    "planning with the label in another letter case",
    { phase: "planning", interactive: false, issueLabels: ["SPEC-Explainer"] },
    "label",
  ],
  [
    "interactive planning without the label",
    { phase: "planning", interactive: true, issueLabels: ["bug"] },
    "ask",
  ],
  [
    "unattended planning without the label",
    { phase: "planning", interactive: false, issueLabels: ["bug"] },
    "none",
  ],
] as const) {
  test(`${name} gives ${request}`, () => {
    assert.equal(
      specExplainerRequest({
        ...input,
        issueLabels: [...input.issueLabels],
        label: "spec-explainer",
      }),
      request,
    );
  });
}

test("an absent label name gives none", () => {
  assert.equal(
    specExplainerRequest({
      phase: "planning",
      interactive: true,
      issueLabels: ["spec-explainer"],
      label: undefined,
    }),
    "none",
  );
});

test("the fact names the configured label, asks, or is empty", () => {
  assert.equal(specExplainerFact("label", "spec-explainer"), F_LABEL);
  assert.equal(
    specExplainerFact("label", "explain-me"),
    F_LABEL.replace("`spec-explainer`", "`explain-me`"),
  );
  assert.equal(specExplainerFact("ask", "spec-explainer"), F_ASK);
  assert.equal(
    specExplainerFact("none" satisfies SpecExplainerRequest, "spec-explainer"),
    "",
  );
});
