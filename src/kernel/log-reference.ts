import { isAbsolute, relative, sep } from "node:path";

/**
 * A reference to a session log that host comments can show: the path
 * relative to the repository root, or relative to the runs directory setting
 * when the log is outside the repository. It never contains an absolute path.
 */
export function logReference(input: {
  repoRoot: string;
  runsDir: string;
  logPath: string;
}): string {
  const inRepository = relative(input.repoRoot, input.logPath);
  if (
    inRepository !== ".." &&
    !inRepository.startsWith(`..${sep}`) &&
    !isAbsolute(inRepository)
  )
    return inRepository.split(sep).join("/");
  const inRuns = relative(input.runsDir, input.logPath);
  return `<paths.runsDir>/${inRuns.split(sep).join("/")}`;
}
