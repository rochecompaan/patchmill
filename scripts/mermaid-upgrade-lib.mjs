export const MERMAID_PACKAGE = "mermaid";

const stableVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const noticesSourceLine =
  /^(- Source: `mermaid@)([^`]+)(` from the npm registry)$/mu;

function normalizeMermaidVersion(value) {
  if (typeof value !== "string" || !stableVersionPattern.test(value)) {
    throw new Error(`Mermaid version must be a stable release: ${value}`);
  }
  return value;
}

export function readVendoredMermaidVersion(sourceJson) {
  return normalizeMermaidVersion(sourceJson?.version);
}

export function compareMermaidVersions(a, b) {
  const left = normalizeMermaidVersion(a).split(".").map(Number);
  const right = normalizeMermaidVersion(b).split(".").map(Number);
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function mermaidReleaseNotesUrl(version) {
  return `https://github.com/mermaid-js/mermaid/releases/tag/mermaid%40${normalizeMermaidVersion(version)}`;
}

/**
 * Selects the target version. A missing current version (no vendored bundle)
 * makes any target an update. An explicit version may be older than the
 * current one, so a maintainer can roll back.
 */
export function resolveMermaidUpgrade({
  currentVersion,
  latestVersion,
  requestedVersion,
  mode,
  validateOnly,
}) {
  if (mode !== "scheduled" && mode !== "manual") {
    throw new Error(`--mode must be scheduled or manual; found ${mode}`);
  }
  if (mode === "scheduled" && requestedVersion !== undefined) {
    throw new Error("--mermaid-version requires --mode manual");
  }
  const target = normalizeMermaidVersion(requestedVersion ?? latestVersion);
  const noUpdate =
    currentVersion !== null &&
    currentVersion !== undefined &&
    compareMermaidVersions(target, currentVersion) === 0;
  return { targetVersion: target, noUpdate, validateOnly: !!validateOnly };
}

export function renderMermaidPullRequestBody(summary) {
  const validation = (summary.validationCommands ?? [])
    .map((command) => `- \`${command}\``)
    .join("\n");
  const from = summary.currentVersion
    ? `from \`${summary.currentVersion}\` `
    : "";
  return `## Mermaid bundle upgrade

Updates the vendored \`${MERMAID_PACKAGE}\` browser bundle ${from}to \`${summary.targetVersion}\`.

## Release notes

- [mermaid@${summary.targetVersion}](${summary.releaseNotesUrl})

## Changed files

- \`vendor/mermaid/mermaid.min.js\`
- \`vendor/mermaid/LICENSE\`
- \`vendor/mermaid/source.json\`
- \`vendor/mermaid/DEPENDENCY-LICENSES.md\`
- \`THIRD_PARTY_NOTICES.md\`

## Validation

${validation}

This pull request is review-gated and does not auto-merge or publish.
`;
}

export function updateNoticesVersion(notices, version) {
  if (!noticesSourceLine.test(notices)) {
    throw new Error("THIRD_PARTY_NOTICES.md has no Mermaid Source line");
  }
  return notices.replace(
    noticesSourceLine,
    (_, start, _old, end) =>
      `${start}${normalizeMermaidVersion(version)}${end}`,
  );
}
