import { createHash } from "node:crypto";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import type { HostProviderId } from "../host/types.ts";
import { isIssueBranch } from "../kernel/names.ts";
import { refArtifacts } from "../kernel/artifact-source.ts";
import {
  isSystemDesignPage,
  systemDesignPagePaths,
  systemDesignPageVersion,
} from "../kernel/system-design-page.ts";
import { createKernelGit } from "../kernel/git.ts";
import type { CommandRunner } from "../process/command.ts";
import type { Artifact } from "./api-types.ts";
import {
  createDocumentCache,
  type DocumentCache,
  type ParsedMarkdown,
} from "./document-cache.ts";
import {
  markdownBlocks,
  markdownLinks,
  markdownTitle,
  type MarkdownLink,
} from "./markdown-blocks.ts";

export { createDocumentCache, type DocumentCache };

export type IssueFile = {
  readonly body: Buffer;
  readonly contentType: string;
};
export type IssueDocuments = {
  readonly artifacts: readonly Artifact[];
  file(id: string): Promise<IssueFile | null>;
};
export type DocumentRepositoryInput = {
  repoRoot: string;
  config: PatchmillConfig;
  baseBranch: string;
  repositoryUrl: string;
  provider: HostProviderId;
  runner: CommandRunner;
};

/** The artifact kind of a linked HTML file, from its name. */
function htmlKind(path: string): "explainer" | "diagram" | "mockup" {
  if (path.endsWith("-explainer.html")) return "explainer";
  if (path.endsWith("-show-me.html")) return "diagram";
  return "mockup";
}

export const fileIdPattern = /^(design|mockup|diagram|explainer)-[0-9a-f]{12}$/;
const MARKDOWN_LIMIT = 1024 * 1024;
const HTML_LIMIT = 5 * 1024 * 1024;
const HTML_ENTRIES = 20;

/** Branch names that may be placed in a ref name without escaping. */
export function validBranchName(branch: string): boolean {
  return !!branch && !/[\s~^:?*[\\]|\.\./.test(branch);
}

/** An immutable host URL for one repository file at one commit. */
export function hostFileUrl(input: {
  repositoryUrl: string;
  provider: HostProviderId;
  commit: string;
  path: string;
}): string {
  const origin = new URL(input.repositoryUrl);
  if (
    !["https:", "http:"].includes(origin.protocol) ||
    origin.username ||
    origin.password
  )
    throw Error("Invalid repository URL.");
  const encoded = input.path.split("/").map(encodeURIComponent).join("/");
  return `${origin.href.replace(/\/$/, "")}/${input.provider === "github-gh" ? "blob" : "src/commit"}/${input.commit}/${encoded}`;
}

/** The configured spec and plan directories, relative and with `/`. */
export function artifactDirectories(
  repoRoot: string,
  config: PatchmillConfig,
): readonly { kind: "spec" | "plan"; path: string }[] {
  return (["spec", "plan"] as const).map((kind) => {
    const path = relative(
      repoRoot,
      resolve(
        repoRoot,
        kind === "spec" ? config.paths.specsDir : config.paths.plansDir,
      ),
    );
    if (
      !path ||
      path === ".." ||
      path.startsWith(`..${sep}`) ||
      isAbsolute(path)
    )
      throw Error("Artifact directory is outside the repository.");
    return { kind, path: path.split(sep).join("/") };
  });
}

type Ref = {
  name: string;
  branch: string;
  remote: boolean;
  label: string;
  commit: string;
};
type Entry = { blob: string; size: number };

/** A repository-relative HTML path for a document link, or null. */
function linkedPath(document: string, target: string): string | null {
  const bare = target.replace(/#.*$/, "");
  if (
    !/\.html?$/i.test(bare) ||
    /^[a-z][a-z0-9+.-]*:/i.test(bare) ||
    /^\/|[?\\%]/.test(bare)
  )
    return null;
  const path = posix.normalize(posix.join(posix.dirname(document), bare));
  return path.startsWith("../") || path === ".." || posix.isAbsolute(path)
    ? null
    : path;
}

/**
 * Finds the system design page, spec, plan, mockups and diagrams of an issue in committed Git
 * objects. A Git failure throws. A skipped document calls `warn`.
 */
export function createIssueDocumentReader(
  input: DocumentRepositoryInput & {
    warn(message: string): void;
    cache?: DocumentCache;
  },
): (issue: number, branches: readonly string[]) => Promise<IssueDocuments> {
  const cache = input.cache ?? createDocumentCache();
  const kernelGit = createKernelGit(input.runner, input.repoRoot);
  const git = async (args: string[], allowed = [0]) => {
    const result = await input.runner("git", ["--literal-pathspecs", ...args], {
      cwd: input.repoRoot,
    });
    if (!allowed.includes(result.code)) throw Error(`git ${args[0]} failed.`);
    return result;
  };
  const blob = async (sha: string) =>
    (await git(["cat-file", "blob", sha])).stdout;
  const parsed = async (sha: string): Promise<ParsedMarkdown> => {
    const cached = cache.markdown(sha);
    if (cached) return cached;
    const source = await blob(sha);
    const value = {
      blocks: markdownBlocks(source),
      title: markdownTitle(source),
      links: markdownLinks(source),
    };
    cache.setMarkdown(sha, value, source.length * 2);
    return value;
  };
  const html = async (sha: string): Promise<Buffer> => {
    const cached = cache.html(sha);
    if (cached) return cached;
    const body = Buffer.from(await blob(sha), "utf8");
    cache.setHtml(sha, body);
    return body;
  };
  return async (issue, branches) => {
    hostFileUrl({ ...input, commit: "0", path: "x" });
    const directories = artifactDirectories(input.repoRoot, input.config);
    const base = input.baseBranch;
    const names = [...new Set(branches)].filter(
      (b) => validBranchName(b) && b !== base,
    );
    const wanted: Omit<Ref, "commit">[] = [
      ...names
        .filter((b) => isIssueBranch(issue, b))
        .map((b) => ({
          name: `refs/heads/${b}`,
          branch: b,
          remote: false,
          label: `On local branch ${b}. Not pushed yet.`,
        })),
      ...names.map((b) => ({
        name: `refs/remotes/origin/${b}`,
        branch: b,
        remote: true,
        label: `On branch ${b}`,
      })),
      ...(validBranchName(base)
        ? [
            {
              name: `refs/remotes/origin/${base}`,
              branch: base,
              remote: true,
              label: `On ${base}`,
            },
          ]
        : []),
    ];
    const refs: Ref[] = [];
    for (const ref of wanted) {
      const result = await git(
        ["rev-parse", "--verify", "--quiet", `${ref.name}^{commit}`],
        [0, 1],
      );
      const sha = result.stdout.trim();
      if (result.code === 0 && /^[a-f0-9]{40,64}$/.test(sha))
        refs.push({ ...ref, commit: sha });
    }
    // A local branch that its pushed branch contains has nothing newer.
    for (const local of refs.filter((ref) => !ref.remote)) {
      const pushed = refs.find((r) => r.remote && r.branch === local.branch);
      if (!pushed) continue;
      const { code } = await git(
        ["merge-base", "--is-ancestor", local.commit, pushed.commit],
        [0, 1],
      );
      if (code === 0) refs.splice(refs.indexOf(local), 1);
    }
    const entries = new Map<string, Promise<Entry | null>>();
    const entry = (commit: string, path: string) => {
      const key = `${commit}:${path}`;
      if (!entries.has(key))
        entries.set(
          key,
          git(["ls-tree", "-l", "-z", "--full-tree", commit, "--", path]).then(
            (r) => {
              const m =
                /^100(?:644|755) blob ([a-f0-9]{40,64}) +(\d+)\t(.*)$/s.exec(
                  r.stdout.split("\0")[0] ?? "",
                );
              return m && m[3] === path
                ? { blob: m[1]!, size: Number(m[2]) }
                : null;
            },
          ),
        );
      return entries.get(key)!;
    };
    /** The first remote ref that holds the same blob decides the location. */
    const place = async (found: Ref, path: string, sha: string) => {
      for (const ref of refs)
        if (ref.remote && (await entry(ref.commit, path))?.blob === sha)
          return {
            commit: ref.commit.slice(0, 7),
            location: ref.label,
            draft: false,
            sourceUrl: hostFileUrl({ ...input, commit: ref.commit, path }),
          };
      return {
        commit: found.commit.slice(0, 7),
        location: found.label,
        draft: true,
        sourceUrl: null,
      };
    };
    const skip = (sha: string, path: string) => {
      if (cache.firstWarning(sha))
        input.warn(
          `Skipped ${path} for issue #${issue}: the file is too large.`,
        );
    };
    const artifacts: Artifact[] = [];
    const sources: {
      kind: "spec" | "plan";
      title: string;
      ref: Ref;
      path: string;
      links: readonly MarkdownLink[];
    }[] = [];
    for (const { kind, path: directory } of directories) {
      for (const ref of refs) {
        // The same newest-file rule that run-once uses for a ref.
        const found = await refArtifacts(
          kernelGit,
          input.repoRoot,
          ref.commit,
          issue,
        ).find(directory, kind);
        if (!found) continue;
        const path = found.split(sep).join("/");
        const name = posix.basename(path);
        const stored = await entry(ref.commit, path);
        if (!stored) break;
        if (stored.size > MARKDOWN_LIMIT) {
          skip(stored.blob, path);
          break;
        }
        const doc = await parsed(stored.blob);
        const title = doc.title ?? name;
        artifacts.push({
          id: kind,
          kind,
          title,
          path,
          ...(await place(ref, path, stored.blob)),
          preview: { kind: "document", blocks: doc.blocks },
        });
        sources.push({ kind, title, ref, path, links: doc.links });
        break;
      }
    }
    const files = new Map<string, string>();
    /** Adds an HTML file, if the ref has it. */
    const addPage = async (
      ref: Ref,
      path: string,
      kind: "design" | ReturnType<typeof htmlKind>,
      title: string,
    ): Promise<void> => {
      const found = await entry(ref.commit, path);
      if (!found) return;
      if (found.size > HTML_LIMIT) {
        skip(found.blob, path);
        return;
      }
      const name = (text: string) =>
        `${kind}-${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
      // An address gives one version, so an old one never opens a newer page.
      const file = name(`${path}\0${found.blob}`);
      files.set(file, found.blob);
      const page = {
        id: name(path),
        title,
        path,
        ...(await place(ref, path, found.blob)),
        preview: {
          kind: "page" as const,
          url: `/files/issues/${issue}/${file}`,
        },
      };
      if (kind === "design")
        artifacts.unshift({
          ...page,
          kind,
          version: systemDesignPageVersion(found.blob),
        });
      else artifacts.push({ ...page, kind });
    };
    // The name gives the page, not a link: an approved spec may have none.
    // Planning can update the page with the plan, so the plan's ref is first. It
    // can have the spec without the page, so other refs with this version of the
    // spec come last. A ref with another version can have the page of an old design.
    // Planning deletes a page that it cannot keep correct, so a page that an
    // earlier ref deleted must not come back from a later one.
    const spec = sources.find((source) => source.kind === "spec");
    if (spec) {
      const plan = sources.find((source) => source.kind === "plan");
      const paths = systemDesignPagePaths(spec.path);
      const own = plan ? [plan.ref, spec.ref] : [spec.ref];
      const version = async (ref: Ref) =>
        (await entry(ref.commit, spec.path))?.blob;
      const wanted = await version(spec.ref);
      const without: Ref[] = [];
      const deleted = async (ref: Ref, path: string) =>
        !!(
          await git([
            "log",
            "-1",
            "--diff-filter=D",
            "--format=%H",
            ref.commit,
            "--",
            path,
          ])
        ).stdout.trim();
      for (const ref of new Set([...own, ...refs])) {
        if (!own.includes(ref) && (await version(ref)) !== wanted) continue;
        const found = await Promise.all(
          paths.map((path) => entry(ref.commit, path)),
        );
        const path = paths.find((_, index) => found[index]);
        if (!path) {
          without.push(ref);
          continue;
        }
        const removed = await Promise.all(
          without.map((earlier) => deleted(earlier, path)),
        );
        if (!removed.includes(true))
          await addPage(ref, path, "design", spec.title);
        break;
      }
    }
    const seen = new Set<string>();
    for (const source of sources)
      for (const link of source.links) {
        if (files.size >= HTML_ENTRIES) break;
        const path = linkedPath(source.path, link.target);
        // A linked system design page is this issue's own, or its parent's.
        if (!path || seen.has(path) || isSystemDesignPage(path)) continue;
        seen.add(path);
        await addPage(
          source.ref,
          path,
          htmlKind(path),
          link.text.trim() || posix.basename(path),
        );
      }
    return {
      artifacts,
      async file(id) {
        const sha = fileIdPattern.test(id) ? files.get(id) : undefined;
        return sha
          ? { body: await html(sha), contentType: "text/html; charset=utf-8" }
          : null;
      },
    };
  };
}

/**
 * Ref names and objects of the issue's branches and the base, to notice a new
 * commit. Never throws: a Git failure gives `refs-unavailable`.
 */
export async function issueRefsFingerprint(input: {
  repoRoot: string;
  runner: CommandRunner;
  issue: number;
  baseBranch: string;
}): Promise<string> {
  try {
    const base = validBranchName(input.baseBranch)
      ? `refs/remotes/origin/${input.baseBranch}`
      : null;
    const result = await input.runner(
      "git",
      [
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        "refs/heads/agent/",
        "refs/remotes/origin/agent/",
        ...(base ? [base] : []),
      ],
      { cwd: input.repoRoot },
    );
    if (result.code !== 0) return "refs-unavailable";
    return result.stdout
      .split("\n")
      .filter((line) => {
        const name = line.slice(0, line.lastIndexOf(" "));
        if (name === base) return true;
        const branch = name.replace(/^refs\/(heads|remotes\/origin)\//, "");
        return branch !== name && isIssueBranch(input.issue, branch);
      })
      .sort()
      .join("\n");
  } catch {
    return "refs-unavailable";
  }
}
