import type { PatchmillConfig } from "../config/config.ts";
import { originHost } from "../host/origin.ts";
import type { Host, HostProviderId } from "../host/types.ts";
import type { CommandRunner } from "../process/command.ts";

/** The key that names one repository: `<provider>:<host>/<owner>/<repo>`. */
export function repositoryKey(input: {
  provider: HostProviderId;
  host: string;
  owner: string;
  repo: string;
}): string {
  const lower = (value: string) => value.toLowerCase();
  return `${input.provider}:${lower(input.host)}/${lower(input.owner)}/${lower(input.repo)}`;
}

/** Reads the repository key from the origin host and `Host.repository()`. */
export async function readRepositoryKey(input: {
  config: PatchmillConfig;
  host: Pick<Host, "repository">;
  runner: CommandRunner;
  repoRoot: string;
}): Promise<string> {
  const [hostName, repository] = await Promise.all([
    originHost(input.runner, input.repoRoot),
    input.host.repository(),
  ]);
  return repositoryKey({
    provider: input.config.host.provider,
    host: hostName,
    owner: repository.owner,
    repo: repository.repo,
  });
}
