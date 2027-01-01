import { X509Certificate } from "node:crypto";

export type CertificateIssue = { level: "error" | "warning"; message: string };
type Options = {
  host?: string;
  authority?: X509Certificate;
  role?: "leaf" | "authority";
  now?: number;
};

const serverAuth = "1.3.6.1.5.5.7.3.1";
const day = 86400000;
/** Apple rejects any TLS leaf above 825 days; publicly trusted CAs are capped at 398. */
export const maxLeafDays = 825;
export const recommendedLeafDays = 398;

export function certificateIssues(cert: X509Certificate, options: Options = {}): CertificateIssue[] {
  const { host, authority, role = "leaf", now = Date.now() } = options;
  const issues: CertificateIssue[] = [];
  const error = (message: string) => issues.push({ level: "error", message });
  const warning = (message: string) => issues.push({ level: "warning", message });
  const from = cert.validFromDate.getTime();
  const to = cert.validToDate.getTime();
  const left = Math.ceil((to - now) / day);
  if (from > now) error("Aún no es válido. Comprueba la fecha y hora del servidor y del dispositivo.");
  if (to <= now) error("Ha vencido. Renueva el certificado.");
  else if (left <= 30) warning("Vence en " + left + " días.");
  if (/sha1|md5/i.test(cert.signatureAlgorithm ?? ""))
    error("Usa una firma obsoleta (" + cert.signatureAlgorithm + ").");
  const bits = cert.publicKey.asymmetricKeyDetails?.modulusLength;
  if (cert.publicKey.asymmetricKeyType === "rsa" && bits && bits < 2048)
    error("La clave RSA tiene " + bits + " bits; se necesitan al menos 2048.");
  if (role === "authority") {
    if (!cert.ca) error("No está marcado como autoridad certificadora (basicConstraints CA:TRUE).");
    return issues;
  }
  if (cert.ca) error("Es una autoridad, no un certificado de servidor.");
  const lifetime = Math.round((to - from) / day);
  if (lifetime > maxLeafDays)
    error("La vigencia es de " + lifetime + " días; Safari, iOS y macOS rechazan más de 825.");
  else if (lifetime > recommendedLeafDays)
    warning("La vigencia es de " + lifetime + " días; al renovarlo conviene no superar 398.");
  const usages = cert.keyUsage;
  if (!usages?.length) error("Falta el uso extendido serverAuth (EKU); Safari, iOS y macOS lo exigen.");
  else if (!usages.includes(serverAuth)) error("El uso extendido no incluye serverAuth.");
  if (!cert.subjectAltName?.includes("DNS:"))
    error("No incluye nombres DNS en SAN; los navegadores ignoran el CN.");
  else if (host && !cert.checkHost(host, { subject: "never" }))
    error("El nombre " + host + " no figura en SAN.");
  if (authority && !(cert.checkIssued(authority) && cert.verify(authority.publicKey)))
    error(
      "No está firmado directamente por la autoridad publicada. Si existe una CA intermedia, Nginx debe servir la cadena completa.",
    );
  return issues;
}

type Entry = { host: string; certificate: string; issues?: CertificateIssue[] };
type Inventory = {
  panel?: Entry;
  domains?: Entry[];
  authority?: { certificate: string; issues?: CertificateIssue[] };
  panelAuthority?: { certificate: string; issues?: CertificateIssue[] };
};
function parse(pem: string | undefined) {
  try {
    return pem ? new X509Certificate(pem) : undefined;
  } catch {
    return undefined;
  }
}
/** Adds the detected problems to each public certificate of the domain inventory. */
export function annotateCertificates<T extends Inventory>(inventory: T, now = Date.now()): T {
  const unreadable = (): CertificateIssue[] => [
    { level: "error", message: "No se pudo leer el certificado." },
  ];
  const authority = parse(inventory.authority?.certificate);
  const panelAuthority = parse(inventory.panelAuthority?.certificate);
  if (inventory.authority)
    inventory.authority.issues = authority
      ? certificateIssues(authority, { role: "authority", now })
      : unreadable();
  if (inventory.panelAuthority)
    inventory.panelAuthority.issues = panelAuthority
      ? certificateIssues(panelAuthority, { role: "authority", now })
      : unreadable();
  const panel = inventory.panel;
  if (panel) {
    const cert = parse(panel.certificate);
    panel.issues = cert
      ? certificateIssues(cert, { host: panel.host, authority: panelAuthority, now })
      : unreadable();
    if (cert && !panelAuthority)
      panel.issues.push({
        level: "warning",
        message:
          "No se encontró la CA pública que firmó el certificado del panel. Si usa una CA intermedia, Nginx debe servir la cadena completa.",
      });
  }
  for (const domain of inventory.domains ?? []) {
    const cert = parse(domain.certificate);
    domain.issues = cert ? certificateIssues(cert, { host: domain.host, authority, now }) : unreadable();
  }
  return inventory;
}
