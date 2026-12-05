import {
  checkControlPlaneUrl,
  type PatchmillConfig,
} from "../config/config.ts";

export const DEFAULT_CONTROL_PLANE_URL = "http://127.0.0.1:4281";

/**
 * The URL that clients use: `PATCHMILL_CONTROL_PLANE_URL`, then
 * `controlPlane.url`, then the default.
 */
export function controlPlaneUrl(
  config: PatchmillConfig,
  env: NodeJS.ProcessEnv,
): string {
  const fromEnv = env.PATCHMILL_CONTROL_PLANE_URL?.trim();
  if (fromEnv)
    return checkControlPlaneUrl(fromEnv, "PATCHMILL_CONTROL_PLANE_URL");
  return config.controlPlane.url ?? DEFAULT_CONTROL_PLANE_URL;
}
