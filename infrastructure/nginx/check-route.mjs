import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "node:tls";

const base = "/etc/private-server/domains/";
const pending = await readFile(base + "verify.next", "utf8").catch((e) => {
  if (e.code !== "ENOENT") throw e;
});
if (pending) {
  const { ip, host, fingerprint } = JSON.parse(pending);
  const ca = await readFile(base + "authority.crt");
  async function check() {
    return new Promise((resolve) => {
      const socket = connect(
        { host: ip, port: 443, servername: host, ca, rejectUnauthorized: true },
        () => {
          const verified =
            socket.authorized && socket.getPeerCertificate().fingerprint256 === fingerprint;
          socket.destroy();
          resolve(verified);
        },
      );
      socket.setTimeout(1500, () => socket.destroy());
      socket.once("error", () => resolve(false));
      socket.once("close", () => resolve(false));
    });
  }
  let success = false;
  for (let retry = 0; retry < 12 && !success; retry++) {
    await delay(250);
    success = await check();
  }
  if (!success) throw Error("La conexión local no entregó el certificado esperado.");
}
