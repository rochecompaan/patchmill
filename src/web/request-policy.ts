import { isIP } from "node:net";
export type PublicOrigin = {
  /** Serialized origin, for example "https://board.example". */
  origin: string;
  /** "http" or "https". */
  scheme: "http" | "https";
  /** Canonical authority with an explicit port, for example "board.example:443". */
  authority: string;
};
export type Binding = {
  host: string;
  address: string;
  port: number;
  interfaces: readonly string[];
  /** Only a value from parsePublicOrigin. */
  publicOrigin?: PublicOrigin;
};
export type RequestPolicy = {
  authority(rawHeaders: readonly string[]): string | null;
  originAllowed(
    method: string,
    rawHeaders: readonly string[],
    authority: string,
  ): boolean;
};
function headerValues(headers: readonly string[], name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < headers.length; i += 2)
    if (headers[i]?.toLowerCase() === name) values.push(headers[i + 1] ?? "");
  return values;
}
const defaultPorts = { http: 80, https: 443 } as const;
function authority(value: string, defaultPort = 80): string | null {
  if (!/^(?:\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9.-]+)(?::[0-9]+)?$/.test(value))
    return null;
  try {
    const parsed = new URL("http://" + value);
    const rawHost = value.startsWith("[")
      ? value.slice(0, value.indexOf("]") + 1)
      : value.split(":")[0]!;
    // Reject alternate numeric IP spellings instead of treating them as DNS names.
    if (
      parsed.hostname[0] !== "[" &&
      isIP(parsed.hostname) &&
      parsed.hostname !== rawHost.toLowerCase()
    )
      return null;
    // new URL drops an explicit :80, so read an explicit port from the raw value.
    const rawPort = value.slice(rawHost.length + 1);
    const port = rawPort ? Number(rawPort) : defaultPort;
    if (port < 1 || port > 65535) return null;
    return `${parsed.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}
function parseOrigin(value: string, pattern: RegExp): PublicOrigin | null {
  const match = pattern.exec(value);
  if (!match) return null;
  const scheme = match[1]!.toLowerCase() as PublicOrigin["scheme"];
  const defaultPort = defaultPorts[scheme];
  const canonical = authority(match[2]!, defaultPort);
  if (!canonical) return null;
  const suffix = `:${defaultPort}`;
  const host = canonical.endsWith(suffix)
    ? canonical.slice(0, -suffix.length)
    : canonical;
  return { origin: `${scheme}://${host}`, scheme, authority: canonical };
}
export function parsePublicOrigin(value: string, name: string): PublicOrigin {
  const parsed = parseOrigin(value, /^(https?):\/\/([^/?#@]+)\/?$/i);
  if (!parsed)
    throw new Error(
      `${name} must be an http or https origin such as https://board.example, with no path, query, fragment or user info.`,
    );
  return parsed;
}
const ipHost = (host: string) => (isIP(host) === 6 ? `[${host}]` : host);
export function isLoopback(host: string): boolean {
  if (host === "localhost") return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  if (isIP(host) !== 6) return false;
  try {
    const canonical = new URL(`http://[${host}]`).hostname;
    return (
      canonical === "[::1]" ||
      /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(canonical)
    );
  } catch {
    return false;
  }
}
export function createRequestPolicy(binding: Binding): RequestPolicy {
  const wildcard = ["0.0.0.0", "::"].includes(binding.host);
  const hosts = wildcard
    ? [...binding.interfaces, "localhost", "127.0.0.1", "::1"]
    : [
        binding.host,
        binding.address,
        ...(isLoopback(binding.address) ? ["localhost"] : []),
      ];
  const allowed = new Set(
    hosts
      .filter((h) => !["0.0.0.0", "::"].includes(h))
      .map((h) => authority(`${ipHost(h)}:${binding.port}`))
      .filter((h) => h !== null),
  );
  const publicOrigin = binding.publicOrigin;
  return {
    authority(headers) {
      const values = headerValues(headers, "host");
      if (values.length !== 1) return null;
      if (
        publicOrigin &&
        authority(values[0]!, defaultPorts[publicOrigin.scheme]) ===
          publicOrigin.authority
      )
        return publicOrigin.authority;
      const canonical = authority(values[0]!);
      return canonical && allowed.has(canonical) ? canonical : null;
    },
    originAllowed(method, headers, host) {
      if (method === "GET" || method === "HEAD") return true;
      const values = headerValues(headers, "origin");
      if (values.length !== 1) return false;
      const value = values[0]!;
      if (publicOrigin) {
        const candidate = parseOrigin(value, /^(https?):\/\/([^/?#@]+)$/i);
        if (
          candidate?.scheme === publicOrigin.scheme &&
          candidate.authority === publicOrigin.authority
        )
          return true;
      }
      if (!allowed.has(host) || !value.startsWith("http://")) return false;
      const candidate = authority(value.slice(7));
      return candidate !== null && candidate === host;
    },
  };
}
