import { execFile } from "node:child_process";
import { randomBytes, X509Certificate } from "node:crypto";
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";
import { deploymentName } from "./contracts.js";

const execute = promisify(execFile);
const base = "/etc/private-server/domains";
const privateName = z
  .string()
  .trim()
  .toLowerCase()
  .max(180)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:lan|home\.arpa|internal)$/);
export const publishDomain = z.strictObject({
  host: privateName,
  project: deploymentName,
  confirmed: z.literal(true),
});
const read = (file: string) => readFile(file, "utf8");
const run = (options: string[]) => execute("/usr/bin/openssl", options, { timeout: 16000 });
export async function publishedRoutes() {
  const config = await read("/etc/private-server/nginx.conf");
  const servers = new Map<number, { ip: string; upstream: number; lan: string }>();
  for (const block of config.split(/\bserver\s*\{/).slice(1)) {
    const listener = /listen\s+(\d+\.\d+\.\d+\.\d+):(\d+)\s+ssl;/.exec(block);
    const behind = /proxy_pass http:\/\/127\.0\.0\.1:(\d+);/.exec(block);
    const ip = listener?.[1];
    if (!ip || !behind || Number(listener[2]) < 1024 || Number(behind[1]) < 1024) continue;
    const lan = Array.from(
      block.matchAll(/^\s*allow (\d+\.\d+\.\d+\.\d+\/\d+);/gm),
      (m) => "allow " + m[1] + ";",
    ).join("\n");
    if (lan) servers.set(Number(listener[2]), { ip, upstream: Number(behind[1]), lan });
  }
  return servers;
}
export async function installedDomains() {
  const files = await readdir(base).catch(() => [] as string[]);
  const results = [];
  for (const file of files.filter((x) => x.endsWith(".conf"))) {
    const host = privateName.safeParse(file.slice(0, -5));
    if (!host.success) continue;
    const conf = await read(join(base, file));
    const project = deploymentName.parse(conf.split("\n")[0]?.slice(2));
    const cert = new X509Certificate(await read(join(base, host.data + ".crt")));
    const ip = /listen (\d+\.\d+\.\d+\.\d+):443/.exec(conf)?.[1];
    if (!ip) continue;
    results.push({
      host: host.data,
      project,
      ip,
      expiry: cert.validTo,
      fingerprint: cert.fingerprint256,
      certificate: cert.toString(),
    });
  }
  return results;
}
const reload = () =>
  execute("/usr/bin/systemctl", ["reload", "private-server-nginx.service"], { timeout: 14000 });
export async function suspendDomains(project: string) {
  const routes = (await installedDomains()).filter((d) => d.project === project);
  if (!routes.length) return;
  for (const { host } of routes) {
    const file = join(base, host + ".conf");
    await rename(file, file + "-" + randomBytes(8).toString("hex") + ".retired");
  }
  await reload();
}
export async function issueDomain(host: string, project: string, port: number) {
  const route = (await publishedRoutes()).get(port);
  if (
    !route ||
    ["private-server.lan", "private-server.internal", "private-server.home.arpa"].includes(host) ||
    !privateName.safeParse(host).success ||
    !deploymentName.safeParse(project).success
  )
    throw Error();
  const { ip, lan, upstream } = route;
  const path = join(base, host);
  const file = path + ".conf";
  const current = await read(file).catch(() => "");
  if (current && !current.startsWith("# " + project + "\n")) throw Error("Ocupado");
  const random = randomBytes(12).toString("hex");
  const key = path + "-" + random + ".key";
  const pub = path + "-" + random + ".crt";
  const ca = join(base, "authority");
  const label = "/CN=" + host;
  await run([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-subj",
    label,
    "-out",
    path + "-" + random + ".csr",
  ]);
  const ext = path + "-" + random + ".ext";
  await writeFile(
    ext,
    [
      "subjectAltName=DNS:" + host,
      "basicConstraints=critical,CA:FALSE",
      "keyUsage=critical,digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
    ].join("\n"),
    { flag: "wx", mode: 0o600 },
  );
  await run([
    "x509",
    "-req",
    "-sha256",
    "-days",
    "365",
    "-in",
    path + "-" + random + ".csr",
    "-CA",
    ca + ".crt",
    "-CAkey",
    ca + ".key",
    "-set_serial",
    "0x" + random,
    "-extfile",
    ext,
    "-out",
    pub,
  ]);
  await run(["verify", "-CAfile", ca + ".crt", "-verify_hostname", host, pub]);
  const conf = `# ${project}
server {
 listen ${ip}:443 ssl;
 server_name ${host};
 if ($host != ${host}) { return 421; }
 ${lan}
 deny all;
 ssl_certificate ${pub};
 ssl_certificate_key ${key};
 ssl_protocols TLSv1.2 TLSv1.3;
 client_max_body_size 2g;
 location / {
  proxy_set_header Host $http_host;
  proxy_set_header X-Forwarded-Proto https;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_request_buffering off;
  proxy_buffering off;
  proxy_pass http://127.0.0.1:${upstream};
 }
}`;
  const tmp = path + "-" + random + ".next";
  await writeFile(tmp, conf, { mode: 0o600, flag: "wx" });
  await rename(tmp, file);
  try {
    await reload();
  } catch (err) {
    if (current) {
      await writeFile(tmp, current, { mode: 0o600 });
      await rename(tmp, file);
    } else await rename(file, path + "-" + random + ".failed");
    await reload().catch(() => undefined);
    throw err;
  }
  await writeFile(path + ".crt", await read(pub), { mode: 0o600 });
  return route;
}
export async function certificateAuthority() {
  const ca = new X509Certificate(await read(join(base, "authority.crt")));
  return { certificate: ca.toString(), fingerprint: ca.fingerprint256 };
}
