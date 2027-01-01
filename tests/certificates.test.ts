import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { annotateCertificates, certificateIssues } from "../apps/admin-api/src/certificates/diagnostics";
import { issueLeaf, leafValidityDays } from "../apps/admin-api/src/certificates/leaf";
import { describe as describeCertificate } from "../apps/admin-api/src/deployments/domains";

const openssl = process.env.OPENSSL ?? "openssl";
const available = (() => {
  try {
    execFileSync(openssl, ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
let dir = "";
let authority = "";
const digest = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

beforeAll(async () => {
  if (!available) return;
  dir = await mkdtemp(join(tmpdir(), "ps-certificates-"));
  authority = join(dir, "authority");
  // Same authority profile as scripts/install/install.sh.
  execFileSync(openssl, [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "3650",
    "-sha256",
    "-subj",
    "/CN=Private Server Domains CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE,pathlen:0",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
    "-addext",
    "nameConstraints=critical,permitted;DNS:.lan,permitted;DNS:.home.arpa,permitted;DNS:.internal",
    "-keyout",
    authority + ".key",
    "-out",
    authority + ".crt",
  ]);
}, 60000);
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test.skipIf(!available)(
  "emite un certificado de servidor con SAN, serverAuth y un año sin tocar la CA",
  async () => {
    const before = [await digest(authority + ".crt"), await digest(authority + ".key")];
    const result = await issueLeaf({
      openssl,
      prefix: join(dir, "galeria.home.arpa-abc"),
      host: "galeria.home.arpa",
      authority,
      serial: "0a1b2c3d4e5f60718293a4b5",
    });
    const cert = new X509Certificate(await readFile(result.pub));
    const root = new X509Certificate(await readFile(authority + ".crt"));
    expect(cert.checkHost("galeria.home.arpa", { subject: "never" })).toBe("galeria.home.arpa");
    expect(cert.keyUsage).toContain("1.3.6.1.5.5.7.3.1");
    expect(cert.ca).toBe(false);
    expect(cert.verify(root.publicKey)).toBe(true);
    const days = (cert.validToDate.getTime() - cert.validFromDate.getTime()) / 86400000;
    expect(Math.round(days)).toBe(leafValidityDays);
    expect(certificateIssues(cert, { host: "galeria.home.arpa", authority: root })).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE KEY/);
    expect(result.fingerprint).toBe(cert.fingerprint256);
    expect([await digest(authority + ".crt"), await digest(authority + ".key")]).toEqual(before);
    expect((await readdir(dir)).filter((f) => f.startsWith("authority"))).toHaveLength(2);
  },
  60000,
);

test.skipIf(!available)(
  "detecta certificados sin EKU ni SAN, con vigencia excesiva o de otra autoridad",
  async () => {
    const pem = join(dir, "legacy.crt");
    execFileSync(openssl, [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "900",
      "-subj",
      "/CN=legacy.home.arpa",
      "-addext",
      "basicConstraints=critical,CA:FALSE",
      "-keyout",
      join(dir, "legacy.key"),
      "-out",
      pem,
    ]);
    const cert = new X509Certificate(await readFile(pem));
    const root = new X509Certificate(await readFile(authority + ".crt"));
    const messages = certificateIssues(cert, { host: "legacy.home.arpa", authority: root })
      .filter((i) => i.level === "error")
      .map((i) => i.message)
      .join("\n");
    expect(messages).toMatch(/825/);
    expect(messages).toMatch(/serverAuth/);
    expect(messages).toMatch(/SAN/);
    expect(messages).toMatch(/autoridad publicada/);
    expect(certificateIssues(root, { role: "authority" })).toEqual([]);
  },
  60000,
);

test.skipIf(!available)("el inventario público no expone claves privadas", async () => {
  const root = new X509Certificate(await readFile(authority + ".crt"));
  const inventory = annotateCertificates({
    authority: describeCertificate(root),
    panel: { host: "private-server.lan", ...describeCertificate(root) },
    domains: [],
  });
  const text = JSON.stringify(inventory);
  expect(text).toContain("BEGIN CERTIFICATE");
  expect(text).not.toMatch(/PRIVATE KEY/);
  expect(inventory.authority.issues).toEqual([]);
  expect(inventory.panel.issues?.some((i) => i.level === "error")).toBe(true);
});

test("la instalación solo crea la CA de dominios cuando no existe ninguno de sus archivos", async () => {
  const installer = await readFile(new URL("../scripts/install/install.sh", import.meta.url), "utf8");
  const created = installer.indexOf('-keyout "$authority.key"');
  const guard = installer.lastIndexOf("if [[ ! -e $authority.key && ! -e $authority.crt ]]", created);
  expect(guard).toBeGreaterThan(0);
  expect(installer.slice(guard, created)).not.toMatch(/\bfi\b/);
  expect(installer.match(/\$authority\.key/g)).toHaveLength(3);
});
