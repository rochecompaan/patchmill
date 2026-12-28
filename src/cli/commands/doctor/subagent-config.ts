import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** pi-subagents 0.91 refuses to load when its config has one of these keys. */
const REMOVED_KEYS = ["toolActivation", "toolDescriptionMode", "waitTool"];

/**
 * Checks the pi-subagents config of an absolute agent directory. Changes
 * nothing, because the file belongs to the user.
 */
export async function checkSubagentConfig(
  agentDir: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const file = join(agentDir, "extensions", "subagent", "config.json");
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true };
    throw error;
  }
  let config: unknown;
  try {
    config = JSON.parse(content);
  } catch {
    return {
      ok: false,
      message: `Invalid JSON in ${file}. Fix or remove the file.`,
    };
  }
  if (typeof config !== "object" || config === null || Array.isArray(config))
    return {
      ok: false,
      message: `${file} must contain a JSON object. Fix or remove the file.`,
    };
  const removed = REMOVED_KEYS.filter((key) => Object.hasOwn(config, key));
  return removed.length
    ? {
        ok: false,
        message: `pi-subagents does not load with these keys in ${file}: ${removed.join(", ")}. Remove them.`,
      }
    : { ok: true };
}
