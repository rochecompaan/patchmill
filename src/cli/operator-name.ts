import { userInfo } from "node:os";

/**
 * The name that a person's commands use with the control plane: the OS user
 * name, or `operator` when Node cannot read it.
 */
export function operatorName(): string {
  try {
    const name = userInfo().username.trim();
    return name || "operator";
  } catch {
    return "operator";
  }
}
