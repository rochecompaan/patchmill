import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { getEventListeners, once } from "node:events";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import {
  descendantGroups,
  piArgs,
  signalGroup,
  supervisePi,
  type PiSessionOptions,
} from "./pi-supervisor.ts";

async function setup(
  t: TestContext,
  capture: (chunk: string, stdout: boolean) => void = () => {},
): Promise<PiSessionOptions> {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-pi-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const originals = [process.stdout.write, process.stderr.write];
  const listeners = [
    process.stdout.listeners("error"),
    process.stderr.listeners("error"),
  ];
  for (const [index, stream] of [process.stdout, process.stderr].entries())
    t.mock.method(stream, "write", (chunk: string, callback?: () => void) => {
      capture(String(chunk), index === 0);
      callback?.();
      return true;
    });
  t.after(() => {
    t.mock.restoreAll();
    assert.equal(process.stdout.write, originals[0]);
    assert.equal(process.stderr.write, originals[1]);
    assert.deepEqual(process.stdout.listeners("error"), listeners[0]);
    assert.deepEqual(process.stderr.listeners("error"), listeners[1]);
  });
  return {
    command: {
      command: process.execPath,
      argsPrefix: [
        "-e",
        "process.stdout.write('ok'); process.stderr.write('warning');",
        "--",
      ],
    },
    cwd: dir,
    agentDir: join(dir, "agent"),
    sessionDir: join(dir, "sessions"),
    promptPath: join(dir, "prompt.md"),
    logPath: join(dir, "pi.log"),
    extensionPaths: [],
    timeoutMs: 3000,
    graceMs: 100,
  };
}

test("piArgs preserves exact public argv including optional skill and ordered extensions", async (t) => {
  const options = await setup(t);
  assert.deepEqual(
    piArgs({
      ...options,
      sessionDir: "/sessions",
      skillPath: "/skill",
      promptPath: "/prompt",
      extensionPaths: ["/one", "/two"],
    }),
    [
      "-p",
      "--session-dir",
      "/sessions",
      "--skill",
      "/skill",
      "-e",
      "/one",
      "-e",
      "/two",
      "@/prompt",
    ],
  );
  assert.deepEqual(
    piArgs({ ...options, sessionDir: "/sessions", promptPath: "/prompt" }),
    ["-p", "--session-dir", "/sessions", "@/prompt"],
  );
});

test("returns stdout only, tees both streams, and reports an ordinary exit", async (t) => {
  const options = await setup(t);
  const chunks: string[] = [];
  const result = await supervisePi({
    ...options,
    onOutput: (chunk) => chunks.push(chunk),
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.aborted, false);
  assert.equal(result.stdout, "ok");
  assert.ok(result.durationMs >= 0);
  const log = await fs.readFile(options.logPath, "utf8");
  assert.ok(log.includes("ok"));
  assert.ok(log.includes("warning"));
  assert.equal(chunks.join(""), log);
});

const fakePiPath = new URL("../../test-support/fake-pi.mjs", import.meta.url)
  .pathname;

async function fake(t: TestContext, steps: unknown[]) {
  const options = await setup(t);
  const script = join(options.cwd, "script.json");
  await fs.writeFile(script, JSON.stringify(steps));
  return {
    ...options,
    command: { command: process.execPath, argsPrefix: [fakePiPath] },
    env: { PATCHMILL_FAKE_PI_SCRIPT: script },
  };
}

test("fake Pi sequences steps, emits environment/result, and persists usage", async (t) => {
  const options = await fake(t, [
    {
      stdout: "ok",
      printEnv: ["PI_CODING_AGENT_DIR", "PATCHMILL_TEST_VALUE"],
      result: { done: true },
      writeFiles: { "nested/file": "first" },
    },
    { stdout: "second", result: null, exitCode: 7 },
  ]);
  const first = await supervisePi({
    ...options,
    env: {
      ...options.env,
      PI_CODING_AGENT_DIR: "wrong",
      PATCHMILL_TEST_VALUE: "inherited override",
    },
  });
  assert.equal(first.exitCode, 0);
  assert.equal(
    first.stdout,
    `ok\n${options.agentDir}\ninherited override\n\`\`\`json\n{"done":true}\n\`\`\`\n`,
  );
  assert.equal(
    await fs.readFile(join(options.cwd, "nested/file"), "utf8"),
    "first",
  );
  assert.equal(
    await fs.readFile(join(options.sessionDir, "fake.jsonl"), "utf8"),
    '{"usage":{"input":100,"output":20,"cost":{"total":0.05}}}\n',
  );
  const second = await supervisePi(options);
  assert.equal(second.stdout, "second\n");
  assert.equal(second.exitCode, 7);
  assert.equal(
    await fs.readFile(
      `${options.env.PATCHMILL_FAKE_PI_SCRIPT}.counter`,
      "utf8",
    ),
    "2",
  );
});

for (const ignoreSigterm of [false, true]) {
  test(
    `timeout terminates fake Pi ${ignoreSigterm ? "with escalation" : "gracefully"}`,
    { timeout: 5000 },
    async (t) => {
      const options = await fake(t, [
        { stdout: "ready", sleepMs: 5000, ignoreSigterm },
      ]);
      const started = performance.now();
      const result = await supervisePi({
        ...options,
        timeoutMs: 300,
        graceMs: 100,
      });
      assert.equal(result.timedOut, true);
      assert.equal(result.aborted, false);
      assert.equal(result.signal, ignoreSigterm ? "SIGKILL" : "SIGTERM");
      assert.ok(result.stdout.includes("ready"));
      assert.ok(performance.now() - started < 1400);
    },
  );
}

test(
  "pre-abort never invokes Pi, and live abort terminates after readiness",
  { timeout: 5000 },
  async (t) => {
    const options = await fake(t, [{ stdout: "ready", sleepMs: 5000 }]);
    const pre = await supervisePi({ ...options, signal: AbortSignal.abort() });
    assert.equal(pre.aborted, true);
    assert.equal(pre.exitCode, null);
    assert.equal(pre.signal, null);
    assert.equal(pre.stdout, "");
    await assert.rejects(
      fs.stat(`${options.env.PATCHMILL_FAKE_PI_SCRIPT}.counter`),
      { code: "ENOENT" },
    );
    const controller = new AbortController();
    const result = await supervisePi({
      ...options,
      signal: controller.signal,
      onOutput: (chunk) => {
        if (chunk.includes("ready")) controller.abort();
      },
    });
    assert.equal(result.aborted, true);
    assert.equal(result.timedOut, false);
    assert.equal(result.signal, "SIGTERM");
  },
);

test(
  "abort escalates the group even after its leader exits and closes its pipes",
  { timeout: 5000 },
  async (t) => {
    const options = await setup(t);
    const controller = new AbortController();
    // A direct descendant-to-test socket closes on death without holding leader pipes.
    const server = createServer();
    let socket: Socket | undefined;
    let death: Promise<void> | undefined;
    const connected = new Promise<void>((resolve) =>
      server.once("connection", (peer) => {
        socket = peer;
        death = new Promise<void>((resolve) =>
          peer.once("close", () => resolve()),
        );
        peer.on("error", (error) => {
          if ((error as NodeJS.ErrnoException).code !== "ECONNRESET")
            throw error;
        });
        resolve();
      }),
    );
    t.after(() => {
      socket?.destroy();
      server.close();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    // IPC is disconnected before readiness; the descendant's stdio is ignored.
    const descendant = `process.on('SIGTERM', () => {}); require('node:net').createConnection(${address.port},'127.0.0.1',()=>{process.send(process.pid); process.disconnect();}); setInterval(() => {}, 1000);`;
    const leader = `const {spawn}=require('node:child_process'); const c=spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:['ignore','ignore','ignore','ipc']}); c.on('message',pid=>{c.once('disconnect',()=>process.stdout.write(JSON.stringify({leader:process.pid,child:pid})+'\\n'));}); setInterval(()=>{},1000);`;
    let pids: { leader: number; child: number } | undefined;
    let acknowledge: () => void;
    const ready = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    t.after(() => {
      if (!pids) return;
      try {
        process.kill(-pids.leader, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    });
    const running = supervisePi({
      ...options,
      command: { command: process.execPath, argsPrefix: ["-e", leader, "--"] },
      signal: controller.signal,
      graceMs: 100,
      onOutput: (chunk) => {
        pids = JSON.parse(chunk);
        acknowledge();
      },
    });
    await Promise.all([connected, ready]);
    assert.ok(socket && !socket.destroyed && death);
    controller.abort();
    const result = await running;
    assert.equal(result.aborted, true);
    assert.equal(result.signal, "SIGTERM");
    assert.ok(pids);
    assert.throws(() => process.kill(pids.leader, 0), { code: "ESRCH" });
    await death;
    assert.equal(socket.destroyed, true);
  },
);

test(
  "spawn, log-open, and callback failures reject without hiding the cause",
  { timeout: 5000 },
  async (t) => {
    const controller = new AbortController();
    const options = { ...(await setup(t)), signal: controller.signal };
    await assert.rejects(
      supervisePi({
        ...options,
        command: { command: "\u0000", argsPrefix: [] },
      }),
      { code: "ERR_INVALID_ARG_VALUE" },
    );
    await assert.rejects(
      supervisePi({
        ...options,
        command: { command: join(options.cwd, "absent"), argsPrefix: [] },
      }),
      { code: "ENOENT" },
    );
    await assert.rejects(supervisePi({ ...options, logPath: options.cwd }), {
      code: "EISDIR",
    });
    const failure = new Error("output callback failed");
    await assert.rejects(
      supervisePi({
        ...options,
        onOutput: () => {
          throw failure;
        },
      }),
      (error: unknown) => error === failure,
    );
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  },
);

test("fake Pi commits and pushes sequenced file changes only to a local bare repo", async (t) => {
  const options = await fake(t, [
    {
      writeFiles: { "tracked.txt": "one" },
      commit: "first change",
      push: true,
    },
    {
      writeFiles: { "tracked.txt": "two" },
      commit: "second change",
      push: true,
    },
  ]);
  const git = promisify(execFile);
  const remote = join(
    options.cwd,
    "..",
    `${options.cwd.split("/").at(-1)}-remote.git`,
  );
  t.after(() => fs.rm(remote, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  const run = (...args: string[]) =>
    git("git", args, { cwd: options.cwd, env });
  await run("init", "--initial-branch=main");
  await run("init", "--bare", remote);
  await run("remote", "add", "origin", remote);
  const running = { ...options, env: { ...env, ...options.env } };
  assert.equal((await supervisePi(running)).exitCode, 0);
  assert.equal(
    (await run("log", "-1", "--format=%s")).stdout.trim(),
    "first change",
  );
  assert.equal((await supervisePi(running)).exitCode, 0);
  assert.equal(
    (await run("--git-dir", remote, "show", "main:tracked.txt")).stdout,
    "two",
  );
  assert.equal((await run("rev-list", "--count", "HEAD")).stdout.trim(), "2");
});

for (const fault of ["write", "close"]) {
  test(`log-${fault} failure preserves errors and releases the real descriptor`, async (t) => {
    const options = await setup(t);
    const primary = new Error(
      fault === "write" ? "write failed" : "callback failed",
    );
    const cleanup = new Error("close failed");
    const open = fs.open;
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
      handle = await open(...args);
      if (fault === "write")
        mock.method(handle, "writeFile", async () => {
          throw primary;
        });
      else {
        const close = handle.close.bind(handle);
        mock.method(handle, "close", async () => {
          await close();
          throw cleanup;
        });
      }
      return handle;
    });
    t.after(() => mock.restoreAll());
    await assert.rejects(
      supervisePi({
        ...options,
        ...(fault === "close"
          ? {
              onOutput: () => {
                throw primary;
              },
            }
          : {}),
      }),
      (error: unknown) => {
        if (fault === "write") assert.equal(error, primary);
        else {
          assert.ok(error instanceof AggregateError);
          assert.deepEqual(error.errors, [primary, cleanup]);
        }
        return true;
      },
    );
    assert.equal(handle?.fd, -1);
  });
}

test("production invocation tees stdout and stderr to console without a callback", async (t) => {
  const stdout: string[] = [],
    stderr: string[] = [];
  const options = await setup(t, (chunk, isStdout) => {
    (isStdout ? stdout : stderr).push(chunk);
  });
  const result = await supervisePi(options);
  assert.equal(result.stdout, "ok");
  assert.equal(stdout.join(""), "ok");
  assert.equal(stderr.join(""), "warning");
  const log = await fs.readFile(options.logPath, "utf8");
  assert.ok(log.includes("ok") && log.includes("warning"));
});

// Failing the second open must still close the first (phase-log) descriptor.
test("aggregate log open failure closes the phase log and never launches Pi", async (t) => {
  const options = await setup(t);
  const open = fs.open;
  let phaseLog: Awaited<ReturnType<typeof fs.open>> | undefined;
  t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
    phaseLog = await open(...args);
    return phaseLog;
  });
  await assert.rejects(
    supervisePi({ ...options, aggregateLogPath: options.cwd }),
    { code: "EISDIR" },
  );
  assert.equal(phaseLog?.fd, -1);
  assert.equal(await fs.readFile(options.logPath, "utf8"), "");
});

for (const sink of ["stdout", "stderr"]) {
  for (const exitsEarly of [false, true]) {
    for (const eventOnly of [false, true]) {
      test(
        `async default ${sink} failure preserves error, reaps child and restores listeners: early=${exitsEarly}, eventOnly=${eventOnly}`,
        { timeout: 5000 },
        async (t) => {
          const options = await setup(t);
          // Isolate real failing Writable streams from the outer test reporter.
          const probe = `
        import assert from 'node:assert/strict';
        import fs from 'node:fs/promises';
        import { Writable } from 'node:stream';
        import { supervisePi } from ${JSON.stringify(import.meta.resolve("./pi-supervisor.ts"))};
        const options = ${JSON.stringify(options)};
        const original = Object.getOwnPropertyDescriptor(process, '${sink}');
        const failure = Object.assign(new Error('async ${sink} EPIPE'), {code:'EPIPE'});
        let pending = false;
        const destination = new Writable({write(chunk, encoding, callback) {
          pending = true;
          setTimeout(() => {
            pending = false;
            ${eventOnly ? "destination.emit('error', failure); callback();" : "callback(failure);"}
          }, 80);
        }});
        // Keep the RED probe bounded, but do not turn the error into supervision.
        const observed = [];
        destination.on('error', error => observed.push(error));
        const before = destination.listeners('error');
        Object.defineProperty(process, '${sink}', {configurable:true, value:destination});
        const pidPath = options.cwd + '/pid';
        const child = "require('node:fs').writeFileSync(" + JSON.stringify(pidPath) + ", String(process.pid)); process.on('SIGTERM',()=>{}); process.${sink}.write('trigger'); ${exitsEarly ? "" : "setInterval(()=>{},1000);"}";
        let rejection;
        let timedOut = false;
        const deadline = setTimeout(() => { timedOut = true; }, 1500);
        try {
          await supervisePi({...options, timeoutMs:1500, graceMs:40,
            command:{command:process.execPath,argsPrefix:['-e',child,'--']}});
        } catch(error) { rejection = error; }
        finally { clearTimeout(deadline); Object.defineProperty(process, '${sink}', original); }
        assert.equal(rejection, failure, 'original async error must reject supervision');
        assert.equal(pending, false, 'pending sink write must settle before return');
        assert.deepEqual(observed, [failure]);
        assert.deepEqual(destination.listeners('error'), before);
        const pid = Number(await fs.readFile(pidPath,'utf8'));
        assert.throws(()=>process.kill(pid,0), {code:'ESRCH'});
        assert.throws(()=>process.kill(-pid,0), {code:'ESRCH'});
        assert.equal(timedOut, false, 'sink failure must stop child before timeout');
        assert.equal(await fs.readFile(options.logPath,'utf8'), 'trigger');
        console.log(JSON.stringify({sink:'${sink}',early:${exitsEarly},eventOnly:${eventOnly},error:rejection.code,pending,listenersRestored:true,childReaped:true,groupGone:true}));
      `;
          const { stdout } = await promisify(execFile)(
            process.execPath,
            ["--input-type=module", "-e", probe],
            { timeout: 3000 },
          );
          t.diagnostic(stdout.trim());
          const receipt = JSON.parse(stdout);
          assert.equal(receipt.error, "EPIPE");
          assert.equal(receipt.childReaped, true);
          assert.equal(receipt.groupGone, true);
          assert.equal(receipt.listenersRestored, true);
        },
      );
    }
  }
}

for (const sink of ["stdout", "stderr"]) {
  for (const closeFails of [false, true]) {
    test(
      `first default ${sink} error during log closure awaits owned shutdown: closeFails=${closeFails}`,
      { timeout: 7000 },
      async (t) => {
        const options = await setup(t);
        // Real streams, descriptors and process groups; isolate the reporter.
        const probe = `
          import assert from 'node:assert/strict';
          import fs from 'node:fs/promises';
          import { Writable } from 'node:stream';
          import { createServer } from 'node:net';
          import { once } from 'node:events';
          import { setTimeout as delay } from 'node:timers/promises';
          import { supervisePi } from ${JSON.stringify(import.meta.resolve("./pi-supervisor.ts"))};
          const options = ${JSON.stringify(options)};
          const original = Object.getOwnPropertyDescriptor(process, '${sink}');
          const open = fs.open;
          const failure = Object.assign(new Error('late ${sink} EPIPE'), {code:'EPIPE'});
          const cleanup = new Error('secondary close failure');
          let wrote = false, errorAt, pids, peer, died = false, settled = false;
          let closed = 0;
          const handles = [];
          const destination = new Writable({write(chunk, encoding, callback) {
            callback(); wrote = true;
          }});
          const observed = [];
          destination.on('error', error => observed.push(error));
          const before = destination.listeners('error');
          const server = createServer(socket => {
            peer = socket;
            socket.on('error', () => {});
            socket.on('close', () => { died = true; });
          });
          server.listen(0, '127.0.0.1');
          await once(server, 'listening');
          const port = server.address().port;
          const descendant = "process.on('SIGTERM',()=>{}); require('node:net').createConnection("+port+",'127.0.0.1',()=>{process.send(process.pid);process.disconnect();}); setInterval(()=>{},1000);";
          const leader = "const {spawn}=require('node:child_process'); const c=spawn(process.execPath,['-e',"+JSON.stringify(descendant)+"],{stdio:['ignore','ignore','ignore','ipc']}); c.on('message',pid=>{c.once('disconnect',()=>{c.unref();require('node:fs').writeFileSync("+JSON.stringify(options.cwd+'/pids')+",JSON.stringify({leader:process.pid,child:pid})); process.${sink}.write('trigger');});});";
          const kill = () => {
            if (pids) { try { process.kill(-pids.leader,'SIGKILL'); } catch(error) { if(error.code!=='ESRCH') throw error; } }
          };
          const watchdog = setTimeout(async () => {
            pids ??= JSON.parse(await fs.readFile(options.cwd+'/pids','utf8'));
            kill();
          }, 2500);
          let rejection, elapsed;
          try {
            Object.defineProperty(process,'${sink}',{configurable:true,value:destination});
            fs.open = async (...args) => {
              const handle = await open(...args);
              handles.push(handle);
              const close = handle.close.bind(handle);
              handle.close = async () => {
                assert.equal(wrote,true,'write must succeed before first sink error');
                pids = JSON.parse(await fs.readFile(options.cwd+'/pids','utf8'));
                assert.throws(()=>process.kill(pids.leader,0),{code:'ESRCH'});
                assert.ok(peer && !peer.destroyed,'descendant is active after leader exit');
                if (!errorAt) {
                  setImmediate(() => { errorAt = performance.now(); destination.destroy(failure); });
                }
                await delay(30);
                assert.equal(settled,false,'must retain ownership during asynchronous close');
                await close();
                closed++;
                if (${closeFails} && closed===1) throw cleanup;
              };
              return handle;
            };
            try {
              await supervisePi({...options,timeoutMs:1800,graceMs:400,
                aggregateLogPath:options.cwd+'/aggregate.log',
                command:{command:process.execPath,argsPrefix:['-e',leader,'--']}});
            } catch(error) { rejection = error; }
            settled = true;
            elapsed = performance.now() - errorAt;
            if (${closeFails}) {
              assert.ok(rejection instanceof AggregateError);
              assert.deepEqual(rejection.errors,[failure,cleanup]);
            } else assert.equal(rejection,failure,'sole error identity must survive');
            assert.equal(closed,2);
            assert.ok(handles.every(handle=>handle.fd===-1),'all real descriptors closed');
            assert.deepEqual(destination.listeners('error'),before);
            assert.deepEqual(observed,[failure]);
            assert.ok(elapsed>=390,'supervision returned before owned shutdown escalation: '+elapsed);
            // Socket closure proves cessation, unlike signal-0 on a zombie.
            await Promise.race([once(peer,'close'),delay(150).then(()=>{
              if (!died) throw new Error('owned descendant still active after supervision');
            })]);
            assert.equal(died,true);
            for (const path of [options.logPath,options.cwd+'/aggregate.log'])
              assert.equal(await fs.readFile(path,'utf8'),'trigger');
          } finally {
            fs.open = open;
            Object.defineProperty(process,'${sink}',original);
            clearTimeout(watchdog);
            kill();
            peer?.destroy();
            await new Promise(resolve=>server.close(resolve));
            await Promise.all(handles.filter(handle=>handle.fd!==-1).map(handle=>handle.close()));
          }
          console.log(JSON.stringify({sink:'${sink}',closeFails:${closeFails},elapsed,closed,
            originalErrorVisible:true,leaderReaped:true,descendantStopped:died,listenersRestored:true}));
        `;
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ["--input-type=module", "-e", probe],
          { timeout: 5000 },
        );
        t.diagnostic(stdout.trim());
        assert.equal(JSON.parse(stdout).descendantStopped, true);
      },
    );
  }
}

test("descendantGroups lists the group of a detached grandchild", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-groups-"));
  const pidFile = join(dir, "grandchild.pid");
  // The grandchild writes its own pid, so no output parsing or spawn timing
  // decides what the test compares.
  const grandchild = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
  const child = spawn(
    process.execPath,
    [
      "-e",
      `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { detached: true, stdio: "ignore" }); setInterval(() => {}, 1000);`,
    ],
    { stdio: "ignore" },
  );
  let pid = 0;
  t.after(async () => {
    child.kill("SIGKILL");
    if (pid && signalGroup(pid, 0)) signalGroup(pid, "SIGKILL");
    await fs.rm(dir, { recursive: true, force: true });
  });
  let groups: number[] = [];
  const deadline = Date.now() + 5000;
  for (;;) {
    pid = Number(await fs.readFile(pidFile, "utf8").catch(() => "0"));
    if (pid) groups = await descendantGroups(child.pid!);
    if (pid && groups.includes(pid)) break;
    assert.ok(
      Date.now() < deadline,
      `pid ${pid}, groups ${JSON.stringify(groups)}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(!groups.includes(process.pid));
});

test("supervisePi without timeoutMs does not time out", async (t) => {
  const options = await fake(t, [{ stdout: "ready", sleepMs: 300 }]);
  const { timeoutMs: _, ...rest } = options;
  const result = await supervisePi(rest);
  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, 0);
  assert.ok(result.stdout.includes("ready"));
});

for (const code of ["ESRCH", "EPERM"]) {
  test(`signalGroup treats ${code} as a group that is gone`, (t) => {
    t.mock.method(process, "kill", () => {
      throw Object.assign(new Error(`kill ${code}`), { code });
    });
    assert.equal(signalGroup(4242, 0), false);
    assert.equal(signalGroup(4242, "SIGKILL"), false);
  });
}

test("signalGroup rethrows unexpected kill errors", (t) => {
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error("kill EINVAL"), { code: "EINVAL" });
  });
  assert.throws(() => signalGroup(4242, 0), /EINVAL/);
});
