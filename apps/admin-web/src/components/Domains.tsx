import { Download, Globe2, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError, api } from "../services/api";
import { applicationResponse } from "./domain-status";
import { Status } from "./Inventory";
import "./domains.css";

type PublicCert = {
  certificate: string;
  fingerprint: string;
  cn: string;
  issuer: string;
  issued: string;
  expiry: string;
  valid: boolean;
  days: number;
  san: string;
  serial: string;
};
type NetworkReport = {
  ip: string;
  http?: number | null;
  dns: "ok" | "mismatch" | "unknown";
  addresses?: string[];
};
type Domain = PublicCert & {
  office?: NetworkReport;
  wireguard?: NetworkReport;
  host: string;
  http?: number | null;
  project: string;
  ip: string;
  expiry: string;
};
type Inventory = {
  history: { at: string; action: string; host: string; project: string }[];
  panel: Domain;
  panelAuthority?: PublicCert;
  domains: Domain[];
  address?: string;
  tunnel?: string;
  authority?: PublicCert;
};
type Project = {
  name: string;
  status: string;
  applicationUrl?: string;
  native?: { port?: number };
  storageBlocked?: boolean;
};

function Certificate({ cert, name, label }: { cert: PublicCert; name: string; label: string }) {
  const file = new File([cert.certificate + "\n"], name + ".crt", {
    type: "application/x-x509-ca-cert",
  });
  const [error, setError] = useState("");
  function download() {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return (
    <div>
      <button type="button" onClick={download}>
        <Download size={16} /> Descargar {label}
      </button>
      {navigator.canShare?.({ files: [file] }) && (
        <button
          type="button"
          onClick={() =>
            navigator.share({ files: [file], title: name }).catch((err) => {
              if (err.name !== "AbortError") setError("Descarga el archivo para compartirlo.");
            })
          }
        >
          <Share2 size={16} /> Compartir
        </button>
      )}

      {error}
    </div>
  );
}

function dnsSummary(d: Domain) {
  const states = [d.office, d.wireguard].filter((v) => v !== undefined);
  if (states.some((v) => v.dns === "mismatch")) return "Revisar IP";
  if (states.length && states.every((v) => v.dns === "ok")) return "Correcto";
  return states.some((v) => v.dns === "ok") ? "Parcial" : "Pendiente";
}
function Connections({
  record,
  copy,
  copied,
}: {
  record: Domain;
  copy: (s: string) => Promise<void>;
  copied: string;
}) {
  return (
    <div className="network-pairs">
      {(["LAN", "WireGuard"] as const).map((network) => {
        const check = network === "LAN" ? record.office : record.wireguard;
        const line = check?.ip + " " + record.host;
        return (
          <section
            className="route-fact"
            key={network + record.host + record.fingerprint + (check?.ip ?? "")}
          >
            <div className="route-top">
              <strong>{network === "LAN" ? "Oficina · LAN" : "Brume 3 · WireGuard"}</strong>
              {check && (
                <button
                  type="button"
                  onClick={() => void copy(line)}
                  title={"Copiar registro A para " + network}
                >
                  {copied === line ? "Copiado" : "Copiar registro A"}
                </button>
              )}
            </div>
            <code>
              {check?.ip ?? "Sin dirección configurada"} {record.host}
            </code>
            <div className="route-top">
              <Status state={check?.dns === "ok" ? "running" : "waiting"}>
                {check?.dns === "ok"
                  ? "DNS correcto"
                  : check?.dns === "mismatch"
                    ? "DNS distinto"
                    : "DNS pendiente"}
              </Status>
              <Status state={check?.http ? "running" : "waiting"}>
                {check?.http ? "HTTPS válido" : "HTTPS sin verificar"}
              </Status>
            </div>
            <small>{applicationResponse(check?.http)}</small>
            {check?.dns === "mismatch" && <p>Respuesta DNS: {check.addresses?.join(", ")}</p>}
            <ClientAccess record={record} network={network} />
          </section>
        );
      })}
    </div>
  );
}

function ClientAccess({ record, network }: { record: Domain; network: "LAN" | "WireGuard" }) {
  const id = [
    "access-check",
    network,
    record.host,
    network === "LAN" ? record.office?.ip : record.wireguard?.ip,
    record.project,
    record.fingerprint,
  ].join("|");
  const [at, setAt] = useState(() => {
    try {
      return Number(localStorage.getItem(id)) || 0;
    } catch {
      return 0;
    }
  });
  const current = Boolean(at && record.valid && Date.now() - at < 86400000 && at <= Date.now());
  function recordResult() {
    if (
      !window.confirm(
        "Confirma únicamente si abriste https://" +
          record.host +
          "/ desde " +
          (network === "LAN"
            ? "un cliente en la red local"
            : "un cliente externo por WireGuard sin Wi-Fi local") +
          " y viste la aplicación sin advertencias. El resultado manual quedará en este navegador durante 24 horas.",
      )
    )
      return;
    const when = Date.now();
    try {
      localStorage.setItem(id, String(when));
    } catch {
      /* Navegación sin almacenamiento persistente. */
    }
    setAt(when);
  }
  return (
    <div className="network-observation">
      <span>
        {network} ·{" "}
        {current
          ? "Confirmación manual · " + new Date(at).toLocaleString("es")
          : "Sin verificar desde un cliente"}
      </span>
      <button
        type="button"
        onClick={recordResult}
        disabled={!record.valid}
        title="Registra el resultado que has comprobado desde un cliente"
      >
        Confirmar acceso
      </button>
    </div>
  );
}
export function Domains({ csrf }: { csrf: string }) {
  const [inventory, setInventory] = useState<Inventory>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState(
    () => new URLSearchParams(location.hash.split("?")[1]).get("project") ?? "",
  );
  const [editing, setEditing] = useState("");
  const [selected, setSelected] = useState("");
  const [copied, setCopied] = useState("");

  const [host, setHost] = useState(project ? project + ".home.arpa" : "");
  const [assigning, setAssigning] = useState(Boolean(project));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState({ field: "", message: "" });
  const [notice, setNotice] = useState("");
  async function refresh() {
    const [data, items] = await Promise.all([
      api<Inventory>("/deployments/domains/inventory"),
      api<Project[]>("/deployments"),
    ]);
    setInventory(data);
    setSelected((current) =>
      data.domains.some((d) => d.host === current) || current === data.panel.host
        ? current
        : (data.domains[0]?.host ?? data.panel.host),
    );
    setProjects(items.filter((x) => x.status !== "retired"));
  }
  useEffect(() => {
    void refresh().catch((err) => setError({ field: "", message: err.message }));
  }, []);
  async function publish(
    action: "assign" | "remove" | "renew" | "edit" = editing ? "edit" : "assign",
    domain?: Domain,
  ) {
    const target = domain?.host ?? host;
    if (
      action === "remove" &&
      !window.confirm("¿Retirar HTTPS de " + target + "? La aplicación conservará sus datos.")
    )
      return;
    setError({ field: "", message: "" });
    setNotice("");
    setPending(true);
    try {
      await api("/deployments/domains/publish", {
        method: "POST",
        headers: { "X-CSRF-Token": csrf, "Content-Type": "application/json" },
        body: JSON.stringify({
          host: target,
          project: domain?.project ?? project,
          action,
          previous: editing || undefined,
          confirmed: true,
        }),
      });
      setEditing("");
      setAssigning(false);
      setSelected(action === "remove" ? "" : target);
      setNotice(
        action === "remove"
          ? "Dominio retirado. Actualiza el registro DNS del router."
          : "HTTPS configurado. Añade el registro en el router y comprueba la resolución desde tu dispositivo.",
      );
      await refresh();
    } catch (err) {
      const field = err instanceof ApiError ? (err.field ?? "") : "";
      setError({
        field,
        message:
          err instanceof Error && err.message
            ? err.message
            : "No se pudo publicar el dominio. Comprueba que la aplicación sigue en marcha y vuelve a intentarlo.",
      });
      if (field)
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>(`.domains form [name="${field}"]`)?.focus(),
        );
    } finally {
      setPending(false);
    }
  }
  const fieldError = (key: string) =>
    error.field === key && (
      <small className="field-message" id={"error-" + (key || "domain")} role="alert">
        {error.message}
      </small>
    );
  const invalid = (key: string) =>
    error.field === key
      ? { "aria-invalid": true as const, "aria-describedby": "error-" + key }
      : { "aria-invalid": undefined };
  /** Checks the form before contacting the server and focuses the first field to fix. */
  function validate() {
    let problem: { field: string; message: string } | undefined;
    if (!project)
      problem = { field: "project", message: "Elige la aplicación que se publicará con este dominio." };
    else if (!host)
      problem = {
        field: "host",
        message: "Escribe un nombre privado, por ejemplo " + project + ".home.arpa.",
      };
    else if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:lan|home\.arpa|internal)$/.test(host))
      problem = {
        field: "host",
        message:
          "Usa solo letras, números y guiones, y termina en .home.arpa, .lan o .internal (por ejemplo " +
          (project || "galeria") +
          ".home.arpa).",
      };
    if (!problem) return true;
    setError(problem);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`.domains form [name="${problem.field}"]`)?.focus(),
    );
    return false;
  }
  const address = inventory?.address;
  const record = inventory?.domains.find((d) => d.host === selected);
  const copy = async (line: string) => {
    try {
      await navigator.clipboard.writeText(line);
      setCopied(line);
    } catch {
      setError({ field: "", message: "Selecciona y copia el registro manualmente." });
    }
  };
  return (
    <div className="domains ps-inventory">
      <div className="ps-buttons">
        <button
          type="button"
          className="primary"
          onClick={() => {
            setAssigning(!assigning);
            setEditing("");
            if (!assigning) {
              setHost("");
              setProject("");
            }
          }}
        >
          {assigning ? "Cerrar formulario" : "+ Asignar dominio"}
        </button>
        {!assigning && notice && <span role="status">{notice}</span>}
      </div>
      <section className="domain-list">
        <div className="domain-line">
          <b>Dominio</b>

          <b>Certificado</b>
          <b>DNS</b>
        </div>
        {inventory &&
          [inventory.panel, ...inventory.domains].map((d) => (
            <button
              type="button"
              className="domain-line"
              key={d.host}
              aria-pressed={selected === d.host}
              onClick={() => setSelected(d.host)}
            >
              <span>
                <Globe2 size={16} /> {d.host}
              </span>

              <Status state={d.valid && d.days > 30 ? "running" : "waiting"}>
                {!d.valid
                  ? "Revisar"
                  : d.days <= 0
                    ? "Vence hoy"
                    : d.days <= 30
                      ? "Quedan " + d.days + " días"
                      : "Vigente"}
              </Status>
              <Status state={dnsSummary(d) === "Correcto" ? "running" : "waiting"}>
                {dnsSummary(d)}
              </Status>
            </button>
          ))}
        {!inventory && error.message && <p role="alert">{error.message}</p>}
      </section>
      {assigning && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (validate()) void publish();
          }}
          noValidate
        >
          <h2>
            <Globe2 /> {editing ? "Editar " + editing : "Asignar dominio"}
          </h2>
          <label>
            Aplicación *
            <select
              disabled={Boolean(editing)}
              required
              name="project"
              {...invalid("project")}
              value={project}
              onChange={(e) => {
                setProject(e.target.value);
                if (error.field === "project") setError({ field: "", message: "" });
                if (!host || host === project + ".home.arpa")
                  setHost(e.target.value ? e.target.value + ".home.arpa" : "");
              }}
            >
              <option value="">Selecciona un despliegue</option>
              {projects.map((p) => {
                const ready = p.native?.port && p.status === "running" && !p.storageBlocked;
                return (
                  <option key={p.name} value={p.name} disabled={!ready}>
                    {p.name}
                    {ready
                      ? ""
                      : p.native?.port
                        ? " · Inicia la aplicación"
                        : " · Sin entrada web aprobada"}
                  </option>
                );
              })}
            </select>
            {fieldError("project")}
          </label>
          <label>
            Dominio privado *
            <input
              required
              maxLength={180}
              name="host"
              {...invalid("host")}
              autoCapitalize="none"
              spellCheck={false}
              placeholder="photos.home.arpa"
              value={host}
              onChange={(e) => {
                setHost(e.target.value.toLowerCase().trim());
                if (error.field === "host") setError({ field: "", message: "" });
              }}
            />
            {fieldError("host")}
          </label>
          <small>
            Usa .home.arpa, .lan o .internal. Al publicar se genera el certificado y se puede reiniciar
            la aplicación para autorizar el nuevo origen.
          </small>
          {fieldError("")}
          <button
            type="submit"
            className="primary"
            disabled={pending || !address || !inventory?.authority}
          >
            {pending ? "Publicando…" : "Publicar con HTTPS"}
          </button>
          {editing && (
            <button type="button" onClick={() => setEditing("")}>
              Cancelar edición
            </button>
          )}
          {notice && <p role="status">{notice}</p>}
        </form>
      )}
      <details className="ps-help">
        <summary>DNS e instalación del certificado CA</summary>
        <h2>DNS de la red privada</h2>
        <p>
          En Red → DNS, abre el editor de hosts. Añade la línea y guarda los cambios. En Windows, instala
          la CA en Usuario actual → Entidades de certificación raíz de confianza. En otros dispositivos
          instala la CA en el almacén de confianza y verifica su huella.
        </p>
        <h3>GL-MT3600BE · LAN</h3>
        {address && host && (
          <button type="button" onClick={() => void copy(address + " " + host)}>
            {copied === address + " " + host ? "Copiado" : "Copiar registro"}
          </button>
        )}
        {address && (
          <code>
            {address} {host || "galeria.home.arpa"}
          </code>
        )}
        {inventory?.tunnel && (
          <>
            <h3>Brume 3 · WireGuard</h3>
            <code>
              {inventory.tunnel} {host || "galeria.home.arpa"}
            </code>
            {host && (
              <button type="button" onClick={() => void copy(inventory.tunnel + " " + host)}>
                {copied === inventory.tunnel + " " + host ? "Copiado" : "Copiar registro VPN"}
              </button>
            )}
          </>
        )}
        <p>Si usas registros DNS, elige tipo A e indica el nombre completo y la IP del Samsung.</p>
        <h3>Confianza en otros dispositivos</h3>
        <p>
          Verifica la huella de la CA privada antes de instalarla en las autoridades raíz de confianza
          del usuario. Comparte únicamente el certificado público.
        </p>
      </details>
      <section>
        {!assigning && notice && <p role="status">{notice}</p>}
        {!assigning && error.message && <p role="alert">{error.message}</p>}
        <p>
          Panel · <a href="https://private-server.lan/">private-server.lan</a>
        </p>
        {record ? (
          <article>
            <h3>
              <a href={"https://" + record.host + "/"}>{record.host}</a> · {record.project}
            </h3>
            <div className="ps-facts">
              <div>
                <b>Certificado HTTPS</b>
                {record.valid ? "Vigente" : "Revisar"} · Vence{" "}
                {new Date(record.expiry).toLocaleDateString("es")} · {record.days} días
              </div>
              <div>
                <b>Renovación</b>
                {inventory?.authority?.valid
                  ? "Automática a 30 días del vencimiento"
                  : "Revisar la CA antes de renovar"}
              </div>
            </div>
            <details>
              <summary>Detalles técnicos y huella</summary>
              <CertInfo cert={record} />
            </details>
            <h3>Acceso</h3>
            <p>
              Aplicación ·{" "}
              {projects.find((q) => q.name === record.project)?.status === "running"
                ? "En marcha"
                : "Revisar"}
            </p>
            <h4>Acceso por red</h4>
            <Connections record={record} copy={copy} copied={copied} />
            <div className="route-top">
              <Certificate name={record.host} label="certificado del dominio" cert={record} />
              <a href={"https://" + record.host + "/"} rel="noreferrer" target="_blank">
                Abrir aplicación ↗
              </a>
            </div>
            <div className="route-actions">
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => {
                  setAssigning(true);
                  setEditing(record.host);
                  setProject(record.project);
                  setHost(record.host);
                  requestAnimationFrame(() => document.querySelector(".domains form")?.scrollIntoView());
                }}
              >
                Editar
              </button>
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => void publish("renew", record)}
              >
                Renovar
              </button>
              <button
                type="button"
                className="danger"
                disabled={pending}
                onClick={() => void publish("remove", record)}
              >
                Retirar dominio
              </button>
            </div>
            <p>Renovación automática · Revisión diaria a partir de 30 días antes del vencimiento.</p>
          </article>
        ) : (
          inventory && (
            <article>
              <h3>{inventory.panel.host} · Administración</h3>
              <div className="ps-facts">
                <div>
                  <b>Vencimiento del panel</b>
                  {new Date(inventory.panel.expiry).toLocaleDateString("es")} · {inventory.panel.days}{" "}
                  días
                </div>
                <div>
                  <b>Renovación supervisada</b>Conservar la CA del panel
                </div>
              </div>
              <progress
                aria-label="Vigencia restante del panel"
                value={Math.max(0, inventory.panel.days)}
                max={Math.max(
                  1,
                  (Date.parse(inventory.panel.expiry) - Date.parse(inventory.panel.issued)) / 86400000,
                )}
              />
              <p>
                Antes de vencer, el administrador debe emitir un certificado para los mismos nombres con
                la CA original del panel. Comprueba los SAN y la cadena, valida Nginx y verifica el
                certificado servido antes de archivar el anterior. Conserva la configuración previa para
                poder recuperarla.
              </p>
              <details>
                <summary>Detalles técnicos y huella</summary>
                <CertInfo cert={inventory.panel} />
              </details>
              <Certificate
                cert={inventory.panel}
                name={inventory.panel.host}
                label="certificado del panel"
              />
              <h4>Acceso por red</h4>
              <Connections record={inventory.panel} copy={copy} copied={copied} />
            </article>
          )
        )}
        {inventory?.panelAuthority && !record && (
          <div className="domain-issuer">
            <h3>Autoridad del panel</h3>
            <p>
              Vence el {new Date(inventory.panelAuthority.expiry).toLocaleDateString("es")} ·{" "}
              {inventory.panelAuthority.days} días
            </p>
            <details>
              <summary>Huella y emisor de la CA del panel</summary>
              <CertInfo cert={inventory.panelAuthority} />
            </details>
            <Certificate
              cert={inventory.panelAuthority}
              name="panel-root"
              label="certificado CA público del panel"
            />
          </div>
        )}
        {inventory?.authority && (
          <div className="ps-ca">
            <h3>Autoridad certificadora de dominios</h3>
            <p>
              Certificado público · {inventory.authority.valid ? "Vigente" : "Revisar"} · Vence{" "}
              {new Date(inventory.authority.expiry).toLocaleDateString("es")}
            </p>
            <Certificate
              cert={inventory.authority}
              name="private-server-domains"
              label="certificado CA público"
            />
            <details>
              <summary>Datos de la autoridad</summary>
              <CertInfo cert={inventory.authority} />
            </details>
          </div>
        )}
        <details>
          <summary>Historial de operaciones</summary>
          {inventory?.history.map((h) => (
            <p key={h.at + h.host}>
              {new Date(h.at).toLocaleString("es")} · {h.host} · {h.project} · {h.action}
            </p>
          ))}
        </details>
      </section>
    </div>
  );
}
function CertInfo({ cert }: { cert: PublicCert }) {
  const date = (v: string) => new Date(v).toLocaleDateString("es");
  const threshold = [7, 15, 30].find((t) => cert.days <= t);
  return (
    <div className="cert-info">
      {threshold && (
        <p role="alert">
          {cert.days <= 0
            ? "Revisa la vigencia"
            : "Aviso de " + threshold + " días · Próximo vencimiento"}
        </p>
      )}
      <dl>
        {Object.entries({
          Emisión: date(cert.issued),
          Vencimiento: date(cert.expiry),
          "Validez restante": cert.days + " días",
          Emisor: cert.issuer,
          CN: cert.cn,
          SAN: cert.san || "Sin nombres adicionales",
          Serie: cert.serial,
          "Huella SHA-256": cert.fingerprint,
          Estado: cert.valid ? "Vigente" : "Fuera de vigencia",
        }).map(([field, value]) => (
          <div key={field}>
            <dt>{field}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <progress
        value={Math.max(cert.days, 0)}
        max={Math.max(1, (Date.parse(cert.expiry) - Date.parse(cert.issued)) / 86400000)}
        aria-label="Validez restante"
      />
    </div>
  );
}
