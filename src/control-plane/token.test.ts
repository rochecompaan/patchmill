import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { DEFAULT_STATE_DIR, resolveControlPlaneToken } from "./token.ts";

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-token-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("env token wins over the file", async (t) => {
  const path = join(await tempDir(t), "token");
  await writeFile(path, "from-file\n");
  assert.equal(
    await resolveControlPlaneToken({
      env: { PATCHMILL_CONTROL_PLANE_TOKEN: "from-env" },
      create: false,
      path,
    }),
    "from-env",
  );
});

test("a blank env token is ignored", async (t) => {
  const path = join(await tempDir(t), "token");
  await writeFile(path, "from-file\n");
  assert.equal(
    await resolveControlPlaneToken({
      env: { PATCHMILL_CONTROL_PLANE_TOKEN: "  " },
      create: false,
      path,
    }),
    "from-file",
  );
});

test("create writes a 64-hex-character file with mode 0600", async (t) => {
  const path = join(await tempDir(t), "token");
  const token = await resolveControlPlaneToken({ env: {}, create: true, path });
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal((await readFile(path, "utf8")).trim(), token);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("create false without a token rejects with a message naming PATCHMILL_CONTROL_PLANE_TOKEN", async (t) => {
  const path = join(await tempDir(t), "token");
  await assert.rejects(
    resolveControlPlaneToken({ env: {}, create: false, path }),
    /PATCHMILL_CONTROL_PLANE_TOKEN/,
  );
});

test("an existing file is reused", async (t) => {
  const path = join(await tempDir(t), "token");
  const first = await resolveControlPlaneToken({ env: {}, create: true, path });
  const second = await resolveControlPlaneToken({
    env: {},
    create: true,
    path,
  });
  assert.equal(second, first);
});

test("create makes a missing state directory with mode 0700", async (t) => {
  const home = await tempDir(t);
  const env = { HOME: home };
  const dir = DEFAULT_STATE_DIR(env);
  assert.equal(dir, join(home, ".local", "state", "patchmill"));
  await resolveControlPlaneToken({ env, create: true });
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.equal(
    (await stat(join(dir, "control-plane.token"))).mode & 0o777,
    0o600,
  );
});
