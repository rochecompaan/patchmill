import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { networkInterfaces } from "node:os";
import { isIP } from "node:net";
import {
  createRequestPolicy,
  isLoopback,
  type PublicOrigin,
} from "./request-policy.ts";
import { resolveWebRoot } from "./assets.ts";
import { createRequestHandler } from "./request.ts";
import type { RunDataSource } from "./run-data.ts";
import type { ServeAuth } from "./auth.ts";
import type { SessionHub } from "./session/types.ts";
import type { Presence } from "./presence.ts";
import type { WaitFeed } from "./wait-feed.ts";
export type ServeOptions = {
  host: string;
  port: number;
  source: RunDataSource;
  auth: ServeAuth;
  webRoot?: string;
  keepAliveMs?: number;
  /** Live data only. `--sample` has no Session hub. */
  sessions?: SessionHub;
  /** Live data only. `--sample` has no presence. */
  presence?: Presence;
  /** Board-wide wait feed. Closed when the server closes. */
  waitFeed?: WaitFeed;
  /**
   * The origin of a TLS reverse proxy, from parsePublicOrigin. A caller with
   * an `https` public origin must create `auth` with `secureCookie: true`.
   * `Serving.origin` and `Serving.url` stay the bound address.
   */
  publicOrigin?: PublicOrigin;
};
export type Serving = {
  origin: string;
  url: string;
  networkExposed: boolean;
  closed: Promise<void>;
  /** Idempotent: repeated calls return the same shutdown promise. */
  close(): Promise<void>;
};
export async function startServeServer(
  options: ServeOptions,
): Promise<Serving> {
  const webRoot = options.webRoot ?? resolveWebRoot();
  const server = createServer();
  let closing: Promise<void> | undefined;
  const streams = new Set<ServerResponse>();
  const close = () =>
    (closing ??= (async () => {
      let failure: unknown;
      // First, so that no request waits for a Selection hook.
      options.source.close?.();
      try {
        await new Promise<void>((resolve, reject) => {
          if (!server.listening) return resolve();
          for (const stream of streams) stream.end();
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeIdleConnections();
        });
      } catch (error) {
        failure = error;
      }
      // Stop wait feed and every Web session before the server is done.
      options.waitFeed?.close();
      await options.sessions?.close();
      if (failure) throw failure;
    })());
  try {
    server.listen(options.port, options.host);
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("Server did not bind to TCP.");
    const policy = createRequestPolicy({
      host: options.host,
      address: address.address,
      port: address.port,
      interfaces: Object.values(networkInterfaces()).flatMap(
        (items) => items?.map((i) => i.address) ?? [],
      ),
      ...(options.publicOrigin ? { publicOrigin: options.publicOrigin } : {}),
    });
    const host = ["0.0.0.0", "::"].includes(options.host)
      ? address.family === "IPv6"
        ? "::1"
        : "127.0.0.1"
      : options.host;
    const origin = `http://${isIP(host) === 6 ? "[" + host + "]" : host}:${address.port}`;
    const url = origin + "/?token=" + encodeURIComponent(options.auth.token);
    const closed = once(server, "close").then(() => {});
    server.on(
      "request",
      createRequestHandler({
        webRoot,
        source: options.source,
        auth: options.auth,
        policy,
        streams,
        closing: () => closing !== undefined,
        keepAliveMs: options.keepAliveMs ?? 15000,
        ...(options.sessions ? { sessions: options.sessions } : {}),
        ...(options.presence ? { presence: options.presence } : {}),
        ...(options.waitFeed ? { waitFeed: options.waitFeed } : {}),
      }),
    );
    server.on("upgrade", (_req, socket) => socket.destroy());
    server.on("connect", (_req, socket) => socket.destroy());
    return {
      origin,
      url,
      networkExposed: !isLoopback(address.address),
      closed,
      close,
    };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Server startup and cleanup failed.",
        { cause: cleanupError },
      );
    }
    throw error;
  }
}
