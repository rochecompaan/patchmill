import type { IssueDependency } from "../host/types.ts";

/**
 * True when the link "`issue` is blocked by `blocker`" would close a
 * dependency loop: `issue` can be reached from `blocker` by following open
 * dependency links in the same repository. Closed dependencies and links to
 * another repository are not followed, because they cannot wait for `issue`.
 * Each issue is read once. A read error rejects.
 */
export async function closesDependencyLoop(input: {
  issue: number;
  blocker: number;
  /** `owner/repo`, compared in lowercase. */
  repository: string;
  listDependencies: (n: number) => Promise<IssueDependency[]>;
}): Promise<boolean> {
  const repository = input.repository.toLowerCase();
  const visited = new Set<number>([input.blocker]);
  const queue = [input.blocker];
  while (queue.length) {
    const next = queue.shift()!;
    for (const dependency of await input.listDependencies(next)) {
      if (dependency.state !== "open") continue;
      if (dependency.repository.toLowerCase() !== repository) continue;
      if (dependency.number === input.issue) return true;
      if (visited.has(dependency.number)) continue;
      visited.add(dependency.number);
      queue.push(dependency.number);
    }
  }
  return false;
}
