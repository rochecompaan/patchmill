import { readdir, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";

/** Choose by issue and file age only; conversation contents are not inputs. */
export async function openIssueConsoleSession(
  cwd: string,
  runsDir: string,
  issue: number,
): Promise<SessionManager> {
  const dir = resolve(cwd, runsDir, `issue-${issue}`, "console");
  const files = await readdir(dir, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const sessions = await Promise.all(
    files
      .filter((file) => file.isFile() && file.name.endsWith(".jsonl"))
      .map(async (file) => {
        const path = resolve(dir, file.name);
        return { path, modified: (await stat(path)).mtimeMs };
      }),
  );
  sessions.sort(
    (a, b) => b.modified - a.modified || b.path.localeCompare(a.path),
  );
  const session = sessions[0]
    ? SessionManager.open(sessions[0].path, dir, cwd)
    : SessionManager.create(cwd, dir);
  // Record the actual CLI/slash-command request, without starting a model turn.
  // A conversation message also makes Pi write the session file, which
  // reopening and newest-session selection need.
  session.appendMessage({
    role: "user",
    content: `Start Issue run #${issue}.`,
    timestamp: Date.now(),
  });
  return session;
}

/**
 * Pi reopens a switched-to session in the previous session's directory, or in
 * Pi's default directory. Keep it in the directory its file lives in, so
 * `/new`, `/fork` and `/clone` stay with that Issue's console sessions.
 */
export function keepSessionInOwnDir(session: SessionManager): SessionManager {
  const file = session.getSessionFile();
  if (!file || !session.isPersisted()) return session;
  const dir = dirname(resolve(file));
  if (resolve(session.getSessionDir()) === dir) return session;
  return SessionManager.open(file, dir, session.getCwd());
}
