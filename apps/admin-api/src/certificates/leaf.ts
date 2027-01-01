import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { certificateIssues } from "./diagnostics.js";

const execute = promisify(execFile);
/** One year keeps new leaves below the 398-day browser limit and Apple's 825-day cap. */
export const leafValidityDays = 365;

export function leafExtensions(host: string) {
  return [
    "subjectAltName=DNS:" + host,
    "basicConstraints=critical,CA:FALSE",
    "keyUsage=critical,digitalSignature,keyEncipherment",
    "extendedKeyUsage=serverAuth",
    "subjectKeyIdentifier=hash",
    "authorityKeyIdentifier=keyid,issuer",
  ];
}

/**
 * Issues a server certificate signed by the existing authority. The authority is only read:
 * this function never creates or replaces it, and it returns paths, never key material.
 */
export async function issueLeaf(options: {
  openssl: string;
  prefix: string;
  host: string;
  authority: string;
  serial: string;
}) {
  const { openssl, prefix, host, authority, serial } = options;
  const run = (args: string[]) => execute(openssl, args, { timeout: 16000 });
  const key = prefix + ".key";
  const request = prefix + ".csr";
  const extensions = prefix + ".ext";
  const pub = prefix + ".crt";
  await run([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-subj",
    "/CN=" + host,
    "-out",
    request,
  ]);
  await writeFile(extensions, leafExtensions(host).join("\n"), { flag: "wx", mode: 0o600 });
  await run([
    "x509",
    "-req",
    "-sha256",
    "-days",
    String(leafValidityDays),
    "-in",
    request,
    "-CA",
    authority + ".crt",
    "-CAkey",
    authority + ".key",
    "-set_serial",
    "0x" + serial,
    "-extfile",
    extensions,
    "-out",
    pub,
  ]);
  await run(["verify", "-CAfile", authority + ".crt", "-verify_hostname", host, pub]);
  const cert = new X509Certificate(await readFile(pub));
  const root = new X509Certificate(await readFile(authority + ".crt"));
  const problem = certificateIssues(cert, { host, authority: root }).find((i) => i.level === "error");
  if (problem) throw Error(problem.message);
  return { key, pub, fingerprint: cert.fingerprint256 };
}
