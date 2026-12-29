import { Resolver } from "node:dns/promises";
import { X509Certificate } from "node:crypto";
import { get } from "node:https";
import { isIPv4 } from "node:net";
import { TLSSocket } from "node:tls";

export async function checkRoute(ip: string, host: string, cert: X509Certificate, ca: string) {
  if (
    !isIPv4(ip) ||
    !/(?:^10\.|^172\.(?:1[6-9]|2[0-9]|3[01])\.|^192\.168\.)/.test(ip) ||
    !cert.checkHost(host) ||
    !/^[a-z0-9.-]+$/.test(host)
  )
    return null;
  return new Promise<number | null>((resolve) => {
    const req = get(
      {
        hostname: ip,
        port: 443,
        servername: host,
        headers: { Host: host },
        ca,
        agent: false,
        timeout: 2600,
        rejectUnauthorized: true,
        signal: AbortSignal.timeout(3000),
      },
      (res) => {
        const match =
          res.socket instanceof TLSSocket &&
          res.socket.getPeerCertificate().fingerprint256 === cert.fingerprint256;
        res.once("end", () => resolve(match && res.complete ? (res.statusCode ?? null) : null));
        res.on("error", () => resolve(null));
        res.resume();
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}

export function allowedAnswer(actual: string[] | undefined, expected: string) {
  if (!actual?.length) return "unknown";
  return actual.every((ip) => ip === expected) ? "ok" : "mismatch";
}
export async function scopedDns(host: string, server: string) {
  if (!/^[a-z0-9.-]{1,253}$/.test(host)) return undefined;
  const resolver = new Resolver({ timeout: 1500, tries: 1 });
  resolver.setServers([server]);
  const query = async (q: Promise<string[]>) =>
    q.catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENODATA" || err.code === "ENOTFOUND") return [];
      throw err;
    });
  try {
    const [a, aaaa] = await Promise.all([
      query(resolver.resolve4(host)),
      query(resolver.resolve6(host)),
    ]);
    return [...new Set([...a, ...aaaa])];
  } catch {
    return undefined;
  }
}

type Entry = { host: string; ip?: string; certificate: string };
type PublicInventory = {
  address?: string;
  tunnel?: string;
  authority?: { certificate: string };
  panelAuthority?: { certificate: string };
  panel: Entry;
  domains: Entry[];
};
export async function inspectInventory(payload: string) {
  const inventory = JSON.parse(payload) as PublicInventory;
  const work = [inventory.panel, ...inventory.domains].filter(Boolean);
  async function check() {
    while (work.length) {
      const d = work.shift();
      if (!d) continue;
      const panel = d === inventory.panel;
      const ca = (panel ? inventory.panelAuthority : inventory.authority)?.certificate;
      let cert: X509Certificate | undefined;
      try {
        if (ca && new X509Certificate(ca).ca) cert = new X509Certificate(d.certificate);
      } catch {
        cert = undefined;
      }
      async function verify(network: "office" | "wireguard", ip: string | undefined) {
        if (!ip || !isIPv4(ip) || (!panel && d?.ip !== inventory.address)) return;
        // Only the two approved private DNS services are queried. No resolver comes from an HTTP parameter.
        const resolver = network === "office" ? "192.168.8.1" : "10.1.0.1";
        const [addresses, http] = await Promise.all([
          scopedDns(d!.host, resolver),
          cert && ca ? checkRoute(ip, d!.host, cert, ca).catch(() => null) : null,
        ]);
        return { ip, addresses, dns: allowedAnswer(addresses, ip), http };
      }
      const [office, wireguard] = await Promise.all([
        verify("office", inventory.address),
        verify("wireguard", inventory.tunnel),
      ]);
      Object.assign(d, { office, wireguard, http: office?.http ?? wireguard?.http ?? null });
    }
  }
  await Promise.all(Array.from({ length: 4 }, check));
  return inventory;
}
