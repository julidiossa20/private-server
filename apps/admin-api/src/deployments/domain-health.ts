import { X509Certificate } from "node:crypto";
import { get } from "node:https";
import { isIPv4 } from "node:net";
import { TLSSocket } from "node:tls";

async function checkRoute(ip: string, host: string, cert: X509Certificate, ca: string) {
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
    req.on("error", () => resolve(null));
  });
}

type Entry = { host: string; ip: string; certificate: string };
export async function inspectInventory(payload: string) {
  const inventory = JSON.parse(payload) as {
    address?: string;
    authority?: { certificate: string };
    domains: Entry[];
  };
  const trust = inventory.authority?.certificate;
  if (!trust || !new X509Certificate(trust).ca) return inventory;
  const ca = trust;
  const work = inventory.domains.slice();
  async function inspect() {
    while (work.length) {
      const d = work.shift();
      if (d && d.ip === inventory.address)
        Object.assign(d, {
          http: await checkRoute(d.ip, d.host, new X509Certificate(d.certificate), ca).catch(() => null),
        });
    }
  }
  await Promise.all(Array.from({ length: 6 }, inspect));
  return inventory;
}
