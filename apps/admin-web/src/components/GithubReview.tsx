import { GitBranch, Search } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api } from "../services/api";

type Inspection = {
  repository: string;
  reference: string;
  commit: string;
  files: string[];
  file: string | null;
  plan?: string;
  review: {
    services: { name: string; image: string | null; build: boolean }[];
    blockers: string[];
  } | null;
};

export function GithubReview({ csrf, onDeploy }: { csrf: string; onDeploy: () => void }) {
  const [url, setUrl] = useState("");
  const [revision, setRevision] = useState("");
  const [inspection, setInspection] = useState<Inspection>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf };

  async function inspect(file?: string, commit?: string) {
    setLoading(true);
    setError("");
    try {
      setInspection(
        await api<Inspection>("/repositories/inspect", {
          method: "POST",
          headers,
          body: JSON.stringify({ url, revision: commit || revision || undefined, file }),
        }),
      );
    } catch (reason) {
      setInspection(undefined);
      setError(reason instanceof Error ? reason.message : "La inspección falló.");
    } finally {
      setLoading(false);
    }
  }
  async function deploy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!inspection?.plan) return;
    const data = new FormData(event.currentTarget);
    setLoading(true);
    setError("");
    try {
      await api("/repositories/deploy", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: data.get("name"),
          plan: inspection.plan,
          confirmed: data.get("confirm") === "on",
        }),
      });
      setInspection(undefined);
      onDeploy();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "El despliegue fue rechazado.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <section className="settings deployment-form">
      <h2>
        <GitBranch size={19} /> Repositorio GitHub
      </h2>
      <p>Inspecciona un Compose público en un commit concreto antes de aprobar una prueba.</p>
      <form
        className="deployment-form"
        onSubmit={(event) => {
          event.preventDefault();
          void inspect();
        }}
      >
        <label>
          URL del repositorio o de la rama
          <input
            required
            type="url"
            value={url}
            placeholder="https://github.com/usuario/proyecto/tree/develop"
            onChange={(event) => {
              setUrl(event.target.value);
              setInspection(undefined);
            }}
            disabled={loading}
          />
        </label>
        <label>
          Rama o commit (opcional)
          <input
            value={revision}
            placeholder="develop"
            onChange={(event) => {
              setRevision(event.target.value);
              setInspection(undefined);
            }}
            disabled={loading}
          />
        </label>
        <button type="submit" className="primary" disabled={loading}>
          <Search size={16} />
          {loading ? "Consultando…" : "Inspeccionar repositorio"}
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {inspection && (
        <section>
          <h3>Revisión de {inspection.reference}</h3>
          <p>
            <code>{inspection.commit}</code>
          </p>
          {inspection.files.length ? (
            <label>
              Archivo Compose
              <select
                value={inspection.file ?? ""}
                disabled={loading}
                onChange={(event) => {
                  void inspect(event.target.value, inspection.commit);
                }}
              >
                {inspection.files.map((file) => (
                  <option key={file} value={file}>
                    {file}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>No se encontró un Compose en la raíz del repositorio.</p>
          )}
          {inspection.review && (
            <>
              <ul>
                {inspection.review.services.map((item) => (
                  <li key={item.name}>
                    {item.name} · {item.image ?? (item.build ? "Requiere compilación" : "Sin imagen")}
                  </li>
                ))}
              </ul>
              {!!inspection.review.blockers.length && (
                <>
                  <h3>Requiere revisión</h3>
                  <ul>
                    {inspection.review.blockers.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          {inspection.plan && (
            <form className="deployment-form" onSubmit={deploy}>
              <label>
                Nombre del despliegue
                <input
                  required
                  name="name"
                  pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
                  placeholder="laboratorio-web"
                />
              </label>
              <label className="confirmation">
                <input required type="checkbox" name="confirm" />
                Autorizo estas imágenes en la red Docker de pruebas sin publicar puertos.
              </label>
              <button type="submit" className="primary" disabled={loading}>
                Crear despliegue de prueba
              </button>
            </form>
          )}
        </section>
      )}
    </section>
  );
}
