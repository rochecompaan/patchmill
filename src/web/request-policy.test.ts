import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRequestPolicy,
  isLoopback,
  parsePublicOrigin,
} from "./request-policy.ts";

test("mapped IPv6 authorities retain valid embedded IPv4 notation", () => {
  const policy = createRequestPolicy({
    host: "::ffff:127.0.0.1",
    address: "::ffff:127.0.0.1",
    port: 4280,
    interfaces: [],
  });
  assert.equal(
    policy.authority(["Host", "[::ffff:127.0.0.1]:4280"]),
    "[::ffff:7f00:1]:4280",
  );
  assert.equal(
    policy.authority(["Host", "[::ffff:7f00:1]:4280"]),
    "[::ffff:7f00:1]:4280",
  );
  assert.equal(policy.authority(["Host", "localhost:4280"]), "localhost:4280");
  assert.equal(isLoopback("::ffff:127.0.0.1"), true);
});
const binding = {
  host: "127.0.0.1",
  address: "127.0.0.1",
  port: 4280,
  interfaces: [],
};
test("only one exact local authority is trusted, never forwarded or suffix names", () => {
  const p = createRequestPolicy(binding);
  for (const host of ["127.0.0.1:4280", "localhost:4280", "LOCALHOST:4280"])
    assert.equal(p.authority(["Host", host]), host.toLowerCase());
  for (const host of [
    "localhost",
    "localhost:4281",
    "localhost.evil:4280",
    "user@localhost:4280",
    "localhost:4280/path",
    "[::1",
    "0x7f000001:4280",
  ])
    assert.equal(p.authority(["Host", host]), null, host);
  assert.equal(p.authority([]), null);
  assert.equal(
    p.authority(["Host", "localhost:4280", "host", "localhost:4280"]),
    null,
  );
  assert.equal(
    p.authority([
      "Host",
      "evil.test:4280",
      "X-Forwarded-Host",
      "localhost:4280",
    ]),
    null,
  );
  assert.equal(
    createRequestPolicy({ ...binding, port: 80 }).authority([
      "Host",
      "localhost",
    ]),
    "localhost:80",
  );
});
test("unsafe methods need a single matching serialized HTTP Origin", () => {
  const p = createRequestPolicy(binding);
  assert.equal(p.originAllowed("GET", [], "localhost:4280"), true);
  assert.equal(
    p.originAllowed(
      "POST",
      ["Origin", "http://localhost:4280"],
      "localhost:4280",
    ),
    true,
  );
  for (const origin of [
    "null",
    "https://localhost:4280",
    "http://evil.test",
    "http://localhost:4280/",
    "http://localhost:4280/path",
    "http://user@localhost:4280",
    "http://localhost:4280?q=1",
    "http://localhost:4280#x",
  ])
    assert.equal(
      p.originAllowed("POST", ["Origin", origin], "localhost:4280"),
      false,
      origin,
    );
  assert.equal(p.originAllowed("POST", [], "localhost:4280"), false);
  assert.equal(
    p.originAllowed(
      "POST",
      ["Origin", "http://localhost:4280", "Origin", "http://localhost:4280"],
      "localhost:4280",
    ),
    false,
  );
});
test("wildcard listeners trust startup IPs but not wildcard authorities or arbitrary DNS", () => {
  const p = createRequestPolicy({
    host: "::",
    address: "::",
    port: 4280,
    interfaces: ["192.0.2.1", "2001:db8::1"],
  });
  for (const host of [
    "localhost:4280",
    "127.0.0.1:4280",
    "[::1]:4280",
    "192.0.2.1:4280",
    "[2001:db8::1]:4280",
  ])
    assert.equal(p.authority(["Host", host]), host);
  for (const host of ["[::]:4280", "0.0.0.0:4280", "office.test:4280"])
    assert.equal(p.authority(["Host", host]), null);
});
const originError =
  /^--public-origin must be an http or https origin such as https:\/\/board\.example, with no path, query, fragment or user info\.$/;
test("parsePublicOrigin accepts only an http or https origin", () => {
  const expected = {
    origin: "https://board.example",
    scheme: "https",
    authority: "board.example:443",
  };
  for (const value of [
    "https://board.example",
    "https://board.example/",
    "HTTPS://Board.Example:443/",
  ])
    assert.deepEqual(parsePublicOrigin(value, "--public-origin"), expected);
  assert.deepEqual(
    parsePublicOrigin("http://board.example:8080", "--public-origin"),
    {
      origin: "http://board.example:8080",
      scheme: "http",
      authority: "board.example:8080",
    },
  );
  assert.equal(
    parsePublicOrigin("https://[::1]:8443", "--public-origin").authority,
    "[::1]:8443",
  );
  for (const value of [
    "ftp://board.example",
    "https://board.example/path",
    "https://board.example?x",
    "https://board.example#x",
    "https://user@board.example",
    "board.example",
    "",
    "https://board.example:0",
  ])
    assert.throws(
      () => parsePublicOrigin(value, "--public-origin"),
      { message: originError },
      value,
    );
});
const publicBinding = {
  ...binding,
  publicOrigin: parsePublicOrigin("https://board.example", "x"),
};
test("a public origin adds one exact authority", () => {
  const p = createRequestPolicy(publicBinding);
  for (const host of ["board.example", "board.example:443", "BOARD.example"])
    assert.equal(p.authority(["Host", host]), "board.example:443", host);
  for (const host of [
    "board.example:80",
    "board.example:8443",
    "evil.example",
    "board.example.evil",
  ])
    assert.equal(p.authority(["Host", host]), null, host);
  for (const host of ["127.0.0.1:4280", "localhost:4280"])
    assert.equal(p.authority(["Host", host]), host);
  const http = createRequestPolicy({
    ...binding,
    publicOrigin: parsePublicOrigin("http://board.example", "x"),
  });
  for (const host of ["board.example", "board.example:80"])
    assert.equal(http.authority(["Host", host]), "board.example:80", host);
});
test("a public host name that is also bound keeps the bound rules", () => {
  const p = createRequestPolicy({
    host: "board.example",
    address: "127.0.0.1",
    port: 80,
    interfaces: [],
    publicOrigin: parsePublicOrigin("https://board.example", "x"),
  });
  for (const host of ["board.example", "board.example:443"])
    assert.equal(p.authority(["Host", host]), "board.example:443", host);
  assert.equal(p.authority(["Host", "board.example:80"]), "board.example:80");
  assert.equal(
    p.originAllowed(
      "POST",
      ["Origin", "http://board.example"],
      "board.example:80",
    ),
    true,
  );
});
test("an identical public and bound authority accepts both origin rules", () => {
  const p = createRequestPolicy({
    ...binding,
    publicOrigin: parsePublicOrigin("https://127.0.0.1:4280", "x"),
  });
  assert.equal(p.authority(["Host", "127.0.0.1:4280"]), "127.0.0.1:4280");
  for (const [origin, allowed] of [
    ["https://127.0.0.1:4280", true],
    ["http://127.0.0.1:4280", true],
    ["https://evil.example", false],
  ] as const)
    assert.equal(
      p.originAllowed("POST", ["Origin", origin], "127.0.0.1:4280"),
      allowed,
      origin,
    );
});
test("a public origin is accepted for unsafe methods", () => {
  const p = createRequestPolicy(publicBinding);
  for (const host of ["board.example:443", "127.0.0.1:4280"])
    assert.equal(
      p.originAllowed("POST", ["Origin", "https://board.example"], host),
      true,
      host,
    );
  assert.equal(
    p.originAllowed(
      "POST",
      ["Origin", "https://board.example:443"],
      "board.example:443",
    ),
    true,
  );
  for (const origin of [
    "http://board.example",
    "http://board.example:443",
    "https://board.example:8443",
    "https://board.example/",
    "https://evil.example",
    "null",
  ])
    assert.equal(
      p.originAllowed("POST", ["Origin", origin], "board.example:443"),
      false,
      origin,
    );
  assert.equal(
    p.originAllowed(
      "POST",
      ["Origin", "http://127.0.0.1:4280"],
      "127.0.0.1:4280",
    ),
    true,
  );
});
