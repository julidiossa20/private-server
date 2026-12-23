import { Camera, Clipboard, Globe2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { api } from "../services/api";
import { Variables } from "./Variables";

export type PhotosPlan = {
  name: string;
  repository: string;
  revision: string;
  url: string;
  files: string;
  state: "prepared";
  database:
    | { mode: "managed"; path: string }
    | { mode: "external"; host: string; port: number; name: string };
  domain: { type: "A"; name: string; value: string; ttl: number };
  dependencies: string[];
};

export function DnsCard({ plan }: { plan: PhotosPlan }) {
  const [copy, setCopy] = useState(false);
  const row = `${plan.domain.type} ${plan.domain.name} ${plan.domain.value}`;
  return (
    <section className="settings dns-card">
      <div className="toolbar">
        <Globe2 size={20} />
        <h2>{plan.domain.name}</h2>
      </div>
      <p>Dominio preparado. HTTPS se activará cuando el servicio esté listo.</p>
      <dl>
        <div>
          <dt>Tipo de registro</dt>
          <dd>A</dd>
        </div>
        <div>
          <dt>Nombre</dt>
          <dd>{plan.domain.name}</dd>
        </div>
        <div>
          <dt>Dirección IPv4</dt>
          <dd>{plan.domain.value}</dd>
        </div>
      </dl>
      <button
        className="secondary"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(row);
            setCopy(true);
          } catch {
            setCopy(false);
          }
        }}
      >
        <Clipboard size={15} /> {copy ? "Registro copiado" : "Copiar registro para el Brume"}
      </button>
    </section>
  );
}

export function PhotoDomains() {
  const [items, setItems] = useState<PhotosPlan[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void api<PhotosPlan[]>("/photos-plans", { signal: controller.signal })
      .then(setItems)
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : "Dominios no disponibles.");
      });
    return () => controller.abort();
  }, []);
  return (
    <>
      <div className="table-box">
        <table>
          <thead>
            <tr>
              <th>Panel actual</th>
              <th>Transporte</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{window.location.hostname}</td>
              <td>{window.location.protocol === "https:" ? "HTTPS" : "Desarrollo local"}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {items?.map((plan) => (
        <DnsCard key={plan.name} plan={plan} />
      ))}
    </>
  );
}

export function PhotosSetup({ csrf }: { csrf: string }) {
  const [mode, setMode] = useState("managed");
  const [name, setName] = useState("family-dev");
  const [dbPath, setDbPath] = useState<string>();
  const [files, setFiles] = useState<string>();
  const [domain, setDomain] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PhotosPlan>();
  const [editing, setEditing] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const value = (name: string) => String(values.get(name) ?? "");
    const db =
      mode === "managed"
        ? { mode, path: value("dbPath") }
        : {
            mode,
            host: value("host"),
            port: Number(value("port")),
            name: value("dbName"),
            user: value("dbUser"),
            password: value("dbPassword"),
            migration:
              value("migrationUser") || value("migrationPassword")
                ? { user: value("migrationUser"), password: value("migrationPassword") }
                : undefined,
          };
    setBusy(true);
    setError("");
    try {
      setResult(
        await api<PhotosPlan>("/photos-plans", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify({
            name: value("name"),
            url: value("url"),
            revision: value("revision") || undefined,
            domain: value("domain"),
            files: value("files"),
            adminEmail: value("email") || undefined,
            database: db,
          }),
        }),
      );
      form.reset();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo preparar Photos.");
    } finally {
      setBusy(false);
    }
  }
  if (result)
    return (
      <>
        <DnsCard plan={result} />
        <section className="settings dns-card">
          <h2>{result.name} · configuración guardada</h2>
          <p>Variables iniciales preparadas para el entorno de desarrollo.</p>
          <ul>
            {result.dependencies.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <button type="button" className="secondary" onClick={() => setEditing(!editing)}>
            {editing ? "Cerrar variables" : "Revisar variables"}
          </button>
        </section>
        {editing && (
          <Variables
            deployment={result.name}
            csrf={csrf}
            close={() => setEditing(false)}
            initialEnvironment="development"
          />
        )}
      </>
    );
  return (
    <form className="settings deployment-form" onSubmit={submit}>
      <h2>
        <Camera size={19} /> Preparar Photos Dev
      </h2>
      <label>
        URL del repositorio
        <input
          name="url"
          type="url"
          required
          placeholder="https://github.com/usuario/photos/tree/develop"
        />
      </label>
      <label>
        Rama o commit (opcional si está en la URL)
        <input name="revision" placeholder="develop" />
      </label>
      <label>
        Nombre del despliegue
        <input
          name="name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
          pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
        />
      </label>
      <fieldset>
        <legend>PostgreSQL</legend>
        <label>
          Conexión
          <select value={mode} onChange={(event) => setMode(event.target.value)}>
            <option value="managed">Crear PostgreSQL para desarrollo</option>
            <option value="external">Usar una instancia PostgreSQL existente</option>
          </select>
        </label>
        {mode === "managed" ? (
          <label>
            Ruta de datos PostgreSQL en el Samsung
            <input
              name="dbPath"
              required
              value={dbPath ?? `/srv/private-server/testing/projects/${name}/postgres`}
              onChange={(event) => setDbPath(event.target.value)}
            />
          </label>
        ) : (
          <>
            <label>
              Servidor PostgreSQL (IP o nombre)
              <input name="host" required />
            </label>
            <label>
              Puerto
              <input name="port" type="number" min={1} max={65535} defaultValue={5432} required />
            </label>
            <label>
              Base de datos
              <input name="dbName" required />
            </label>
            <label>
              Usuario de la aplicación
              <input name="dbUser" required />
            </label>
            <label>
              Contraseña de PostgreSQL
              <input name="dbPassword" type="password" autoComplete="new-password" required />
            </label>
            <label>
              Usuario de migraciones (opcional)
              <input name="migrationUser" />
            </label>
            <label>
              Contraseña de migraciones
              <input name="migrationPassword" type="password" autoComplete="new-password" />
            </label>
          </>
        )}
      </fieldset>
      <label>
        Ruta de archivos en el Samsung
        <input
          name="files"
          required
          value={files ?? `/srv/private-server/testing/projects/${name}/media`}
          onChange={(event) => setFiles(event.target.value)}
        />
      </label>
      <label>
        Dominio privado
        <input
          name="domain"
          required
          value={domain ?? `${name}.home.arpa`}
          onChange={(event) => setDomain(event.target.value)}
        />
      </label>
      <label>
        Correo del administrador de Photos (opcional)
        <input name="email" type="email" />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="primary" disabled={busy}>
        {busy ? "Guardando…" : "Preparar aplicación y registro DNS"}
      </button>
    </form>
  );
}
