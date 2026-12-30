import { readFile } from "node:fs/promises";
import { request } from "node:https";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const base = "/etc/private-server/domains/";
const pending = await readFile(join(base, "verify.next"), "utf8").catch((e) => {
  if (e.code !== "ENOENT") throw e;
});
if (pending) {
  const { ip: lan, host, fingerprint } = JSON.parse(pending);
  const ip = Object.values(networkInterfaces())
    .flat()
    .some((a) => a?.address === lan)
    ? lan
    : (await readFile("/etc/private-server/wireguard.address", "utf8")).trim();
  const ca = await readFile(join(base, "authority.crt"));
  async function check() {
    return new Promise((resolve) => {
      const ctrl = AbortSignal.timeout(1900);
      const probe = request(
        {
          hostname: ip,
          port: 443,
          path: "/",
          method: "GET",
          servername: host,
          headers: { Host: host, Connection: "close", "Accept-Encoding": "identity" },
          rejectUnauthorized: true,
          agent: false,
          ca,
          signal: ctrl,
        },
        (response) => {
          const peer = response.socket;
          const status = response.statusCode ?? 0;
          const ok =
            peer.authorized &&
            peer.getPeerCertificate().fingerprint256 === fingerprint &&
            ((status >= 200 && status < 400) || status === 401 || status === 403) &&
            !response.headers["x-private-server-fallback"];
          response.once("end", () => resolve(ok && response.complete));
          response.once("error", () => resolve(false));
          response.once("aborted", () => resolve(false));
          response.resume();
        },
      );
      probe.on("error", () => resolve(false));
      probe.end();
    });
  }
  let success = false;
  for (let retry = 0; retry < 7 && !success; retry++) {
    await delay(320);
    success = await check();
  }
  if (!success)
    throw Error("Fallo de HTTP, aplicación, SNI, identidad o certificado en el proxy privado.");
}
