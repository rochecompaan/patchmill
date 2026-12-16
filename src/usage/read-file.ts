import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";

/**
 * Reads a regular file. The non-blocking open keeps a FIFO or another special
 * file from holding up the recorder; such a file throws.
 */
export async function readRegularFile(path: string): Promise<Buffer> {
  const handle = await fs.open(
    path,
    fsConstants.O_RDONLY | fsConstants.O_NONBLOCK,
  );
  try {
    if (!(await handle.stat()).isFile())
      throw new Error(`${path} is not a regular file`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
