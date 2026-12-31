// Load this module with --import in each run that uses --test-force-exit.
// That flag calls process.exit() after the last test, and process.exit() drops
// the output that is still in the queue of a pipe. The test runner then loses
// results without an error. Blocking output leaves nothing in the queue. See
// #543.
//
// setBlocking is not a documented Node API. If it does not exist, the results
// can be lost again, and test-file-completion-reporter.mjs fails the run.
for (const stream of [process.stdout, process.stderr]) {
  stream._handle?.setBlocking?.(true);
}
