import type { LabelsConfig } from "../config/config.ts";
import type { Host, LabelDefinition } from "../host/types.ts";

export function labelCatalog(labels: LabelsConfig): LabelDefinition[] {
  return [
    {
      name: labels.ready,
      color: "#2ea043",
      description: "Suitable for automated agent processing",
    },
    {
      name: labels.inProgress,
      color: "#fbca04",
      description: "Issue is currently being processed by automation",
    },
    {
      name: labels.needsInfo,
      color: "#8957e5",
      description:
        "Needs reporter information or human decision before planning",
    },
    {
      name: labels.done,
      color: "#0e8a16",
      description: "Issue was completed by automation",
    },
    {
      name: labels.unsuitable,
      color: "#8b949e",
      description: "Not suitable for automated implementation",
    },
    {
      name: labels.requireSpecApproval,
      color: "#d93f0b",
      description: "Spec approval is required for this issue",
    },
    {
      name: labels.skipSpecApproval,
      color: "#c5def5",
      description: "Spec approval is skipped for this issue",
    },
    {
      name: labels.requirePlanApproval,
      color: "#d93f0b",
      description: "Plan approval is required for this issue",
    },
    {
      name: labels.skipPlanApproval,
      color: "#c5def5",
      description: "Plan approval is skipped for this issue",
    },
    {
      name: labels.includeSystemDesignPage,
      color: "#1d76db",
      description: "Planning makes a system design page for this issue",
    },
  ];
}

/**
 * Catalog labels that the host does not have, in catalog order. The labels
 * that a human sets match without letter case, as they do on an issue.
 */
export function missingLabels(
  labels: LabelsConfig,
  inventory: readonly string[],
): LabelDefinition[] {
  const exact = new Set(inventory);
  const folded = new Set(inventory.map((name) => name.toLowerCase()));
  const humanLabels = new Set([
    labels.requireSpecApproval,
    labels.skipSpecApproval,
    labels.requirePlanApproval,
    labels.skipPlanApproval,
    labels.includeSystemDesignPage,
  ]);
  return labelCatalog(labels).filter(({ name }) =>
    humanLabels.has(name) ? !folded.has(name.toLowerCase()) : !exact.has(name),
  );
}

export async function ensureLabels(
  host: Host,
  labels: LabelsConfig,
): Promise<string[]> {
  const created: string[] = [];
  for (const label of missingLabels(labels, await host.listLabels())) {
    // Two roles can share a name.
    if (created.includes(label.name)) continue;
    await host.createLabel(label);
    created.push(label.name);
  }
  return created;
}
