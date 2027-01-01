import { BookOpen, Braces, Download, FileText, Layers3, ServerCog, ShieldCheck } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "../services/api";
import "./deployment-guide.css";

type Guide = { contractVersion: number; available: boolean };
type Item = { id: string; path: string; icon: ReactNode; title: string; description: ReactNode };

async function download(path: string) {
  const response = await fetch("/api/guide/" + path, { credentials: "same-origin", cache: "no-store" });
  if (response.status === 401) window.dispatchEvent(new Event("session-expired"));
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw Error(body?.error ?? "No se pudo descargar el archivo.");
  }
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name ?? path;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function DeploymentGuide() {
  const [guide, setGuide] = useState<Guide>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api<Guide>("/guide")
      .then(setGuide)
      .catch(() => setGuide(undefined));
  }, []);
  const items: Item[] = [
    {
      id: "document",
      path: "document",
      icon: <FileText size={18} />,
      title: "Guía para desarrolladores",
      description: "Arquitectura, requisitos y convenciones de despliegue.",
    },
    {
      id: "templates",
      path: "templates",
      icon: <Layers3 size={18} />,
      title: "Plantillas Docker Compose",
      description: "Aplicación sencilla, API y base de datos.",
    },
    {
      id: "contract",
      path: "contract",
      icon: <Braces size={18} />,
      title: "Contrato de despliegue",
      description: (
        <>
          Configuración avanzada y variables automáticas.
          {guide && <span className="guide-version"> Versión {guide.contractVersion}</span>}
        </>
      ),
    },
    {
      id: "capabilities",
      path: "capabilities",
      icon: <ServerCog size={18} />,
      title: "Capacidades del servidor",
      description: "Arquitectura, recursos y versiones compatibles.",
    },
  ];
  const missing = guide && !guide.available;
  return (
    <>
      <h2 className="guide-title">
        <BookOpen size={15} aria-hidden="true" /> Guía de despliegue
      </h2>
      <section className="settings deployment-guide">
        <p>Prepara tus aplicaciones para Private Server.</p>
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <span className="guide-icon" aria-hidden="true">
                {item.icon}
              </span>
              <div>
                <b>{item.title}</b>
                <small>{item.description}</small>
              </div>
              <button
                type="button"
                className="secondary"
                aria-label={"Descargar " + item.title}
                disabled={
                  busy !== "" || (missing === true && ["document", "templates"].includes(item.id))
                }
                onClick={() => {
                  setBusy(item.id);
                  setError("");
                  download(item.path)
                    .catch((e: Error) => setError(e.message))
                    .finally(() => setBusy(""));
                }}
              >
                <Download size={16} /> {busy === item.id ? "Descargando…" : "Descargar"}
              </button>
            </li>
          ))}
        </ul>
        {error && <p role="alert">{error}</p>}
        <p className="guide-safe">
          <ShieldCheck size={16} aria-hidden="true" /> Los archivos exportados no incluyen credenciales
          ni secretos.
        </p>
      </section>
    </>
  );
}
