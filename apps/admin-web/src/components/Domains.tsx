import { Download, Globe2, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError, api } from "../services/api";
import "./domains.css";

type PublicCert = { certificate: string; fingerprint: string };
type Domain = PublicCert & { host: string; project: string; ip: string; expiry: string };
type Inventory = { domains: Domain[]; address?: string; authority?: PublicCert };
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
      <small>SHA-256 · {cert.fingerprint}</small>
      {error}
    </div>
  );
}

export function Domains({ csrf }: { csrf: string }) {
  const [inventory, setInventory] = useState<Inventory>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState("");
  const [host, setHost] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState({ field: "", message: "" });
  const [notice, setNotice] = useState("");
  async function refresh() {
    const [data, items] = await Promise.all([
      api<Inventory>("/deployments/domains/inventory"),
      api<Project[]>("/deployments"),
    ]);
    setInventory(data);
    setProjects(items.filter((x) => x.status !== "retired"));
  }
  useEffect(() => {
    void refresh().catch((err) => setError({ field: "", message: err.message }));
  }, []);
  async function publish() {
    setError({ field: "", message: "" });
    setNotice("");
    setPending(true);
    try {
      await api("/deployments/domains/publish", {
        method: "POST",
        headers: { "X-CSRF-Token": csrf, "Content-Type": "application/json" },
        body: JSON.stringify({ host, project, confirmed: true }),
      });
      setNotice(
        "HTTPS configurado. Añade el registro en el router y comprueba la resolución desde tu dispositivo.",
      );
      await refresh();
    } catch (err) {
      setError({
        field: err instanceof ApiError ? (err.field ?? "") : "",
        message: err instanceof Error ? err.message : "Error de publicación.",
      });
    } finally {
      setPending(false);
    }
  }
  const fieldError = (key: string) => error.field === key && <span role="alert">{error.message}</span>;
  const address = inventory?.address;
  return (
    <div className="domains">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void publish();
        }}
      >
        <h2>
          <Globe2 /> Agregar dominio privado
        </h2>
        <label>
          Aplicación *
          <select required value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">Selecciona un despliegue</option>
            {projects.map((p) => {
              const ready =
                p.native?.port && p.status === "running" && !p.storageBlocked && p.applicationUrl;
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
            placeholder="galeria.home.arpa"
            value={host}
            onChange={(e) => setHost(e.target.value.toLowerCase().trim())}
          />
          {fieldError("host")}
        </label>
        <small>
          Usa .home.arpa, .lan o .internal. Al publicar se genera el certificado y se puede reiniciar la
          aplicación para autorizar el nuevo origen.
        </small>
        {fieldError("")}
        <button
          type="submit"
          className="primary"
          disabled={pending || !address || !inventory?.authority}
        >
          {pending ? "Publicando…" : "Publicar con HTTPS"}
        </button>
        {notice && <p role="status">{notice}</p>}
      </form>
      <section>
        <h2>DNS del GL-MT3600BE</h2>
        <p>En Red → DNS, abre el editor de hosts. Añade esta línea y guarda los cambios.</p>
        {address && (
          <code>
            {address} {host || "galeria.home.arpa"}
          </code>
        )}
        <p>Si usas registros DNS, elige tipo A e indica el nombre completo y la IP del Samsung.</p>
        <h3>Confianza en otros dispositivos</h3>
        <p>
          Verifica la huella de la CA privada antes de instalarla en las autoridades raíz de confianza
          del usuario. Comparte únicamente el certificado público.
        </p>
        {inventory?.authority && (
          <Certificate cert={inventory.authority} name="private-server-domains" label="CA privada" />
        )}
      </section>
      <section>
        <h2>Dominios publicados</h2>
        <p>
          Panel · <a href="https://private-server.lan/">private-server.lan</a>
        </p>
        {inventory?.domains.map((d) => (
          <article key={d.host}>
            <h3>
              <a href={"https://" + d.host + "/"}>{d.host}</a> · {d.project}
            </h3>
            <code>
              A · {d.host} → {d.ip}
            </code>
            <p>Válido hasta {new Date(d.expiry).toLocaleDateString("es")}</p>
            <Certificate name={d.host} label="certificado" cert={d} />
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setProject(d.project);
                setHost(d.host);
                window.scrollTo(0, 0);
              }}
            >
              Preparar renovación
            </button>
          </article>
        ))}
      </section>
    </div>
  );
}
