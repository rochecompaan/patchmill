import type { Approvals } from "../src/kernel/approval.ts";

/** The Approval choice of an issue without labels under the default config. */
export const skippedApprovals: Approvals = {
  spec: { required: false, reason: "skipped, repository default" },
  plan: { required: false, reason: "skipped, repository default" },
};
