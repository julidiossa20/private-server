import { DiskCenter } from "./DiskCenter";
import { LocalImports } from "./LocalImports";
import "../styles/storage.css";
import { useEffect, useState } from "react";
import { api } from "../services/api";

type Disk = {
  reserved?: number;
  path?: string;
  device?: string;
  uuid?: string;
  fs?: string;
  state: string;
  model?: string;
  folders?: string[];
  capacity?: number;
  total?: number;
  free?: number;
};
function size(bytes?: number) {
  return bytes === undefined ? "Sin comprobar" : (bytes / 1024 ** 3).toFixed(1) + " GiB";
}
export function Storage({ csrf }: { csrf: string }) {
  const [writing, setWriting] = useState(false);
  const [write, setWrite] = useState("");
  const [disk, setDisk] = useState<Disk>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api<Disk>("/storage", { signal: controller.signal })
      .then(setDisk)
      .catch(() => {
        if (!controller.signal.aborted) setDisk({ state: "Consulta fallida" });
      });
    return () => controller.abort();
  }, [attempt]);
  return (
    <section className="settings deployment-form">
      {!disk && <h2>TerraMaster D4-320</h2>}
      {disk?.state !== "operativo" && <p role="status">{disk?.state ?? "Comprobando montaje…"}</p>}
      {disk && (
        <DiskCenter key={disk.uuid} csrf={csrf} disk={disk} refresh={() => setAttempt((a) => a + 1)} />
      )}
      <LocalImports csrf={csrf} />
      {disk?.path ? (
        <details>
          <summary>Identidad y montaje</summary>
          <dl>
            {Object.entries({
              Modelo: disk.model,
              "Capacidad nominal": disk.capacity
                ? (disk.capacity / 1e12).toLocaleString("es", { maximumFractionDigits: 2 }) + " TB"
                : undefined,
              Disco: disk.device,
              UUID: disk.uuid,
              Formato: disk.fs,
              Montaje: disk.path,
              "Capacidad útil": size(disk.total),
              "Ocupado y reservado": size(
                disk.total !== undefined && disk.free !== undefined ? disk.total - disk.free : undefined,
              ),
              Libre: size(disk.free),
            }).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value ?? "Sin comprobar"}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : (
        <p>Conecta el disco y registra el montaje con el administrador del sistema.</p>
      )}

      <p>
        {disk?.state === "operativo"
          ? "La escritura se verifica en el ejecutor antes de iniciar."
          : "Los proyectos persistentes permanecen bloqueados."}
      </p>
      <div className="storage-checks">
        {disk?.state === "operativo" && (
          <button
            type="button"
            disabled={writing}
            className="primary"
            onClick={async () => {
              if (
                !window.confirm(
                  "Se comprobará la escritura en deployments/.write-check del almacenamiento registrado. ¿Continuar?",
                )
              )
                return;
              setWriting(true);
              setWrite("");
              try {
                await api("/storage/check", {
                  method: "POST",
                  headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
                  body: JSON.stringify({ confirmed: true }),
                });
                setWrite("Escritura verificada · " + new Date().toLocaleString("es"));
              } catch {
                setWrite("No se pudo confirmar la escritura. Revisa el disco y los permisos.");
              } finally {
                setWriting(false);
              }
            }}
          >
            Comprobar escritura
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={writing}
          onClick={() => {
            setDisk(undefined);
            setWrite("");
            setAttempt(attempt + 1);
          }}
        >
          Comprobar de nuevo
        </button>
      </div>
      {write && <p role="status">{write}</p>}
    </section>
  );
}
