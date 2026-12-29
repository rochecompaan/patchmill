import { resolve } from "node:path";

// A test reporter that fails the run when a test file does not report
// completely. The runner itself reports such a file as passed. See #543.
export default async function* testFileCompletion(source) {
  const started = new Set();
  const completed = new Set();

  for await (const { type, data } of source) {
    if (
      type === "test:enqueue" &&
      data.nesting === 0 &&
      data.file !== undefined &&
      // The runner names the entry of a file by its path, which can be
      // relative. A test inside a file has its own name.
      resolve(data.name) === data.file
    ) {
      started.add(data.file);
    } else if (type === "test:summary" && data.file !== undefined) {
      // A test file sends its summary last, so a lost end also loses this.
      completed.add(data.file);
    }
  }

  if (started.size === 0) {
    process.exitCode = 1;
    yield "No test file ran.\n";
    return;
  }

  const incomplete = [...started].filter((file) => !completed.has(file));
  if (incomplete.length === 0) {
    yield `All ${started.size} test files reported completely.\n`;
    return;
  }

  process.exitCode = 1;
  yield `${incomplete.length} of ${started.size} test files did not report completely:\n`;
  for (const file of incomplete) yield `${file}\n`;
}
