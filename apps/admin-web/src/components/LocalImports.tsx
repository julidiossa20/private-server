import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "../services/api";

type ImportVolume = {
  uuid: string;
  device: string;
  label?: string;
  fs: string;
  model?: string;
  bus?: string;
  capacity: number;
  state: string;
  folder?: string;
};
type Inventory = { ready: boolean; busy: boolean; volumes: ImportVolume[] };

const stateHelp: Record<string, string> = {
  disponible: "Listo para montar en modo de solo lectura.",
  montado: "Visible en Photos. Desmóntalo antes de desconectarlo.",
  sistema: "Disco del sistema. Nunca se ofrece para importar.",
  almacenamiento: "Almacenamiento principal de Private Server.",
  "en uso": "Ya está montado por otro servicio.",
  "no compatible": "Formato no compatible. Usa ext4, exFAT, FAT32 o NTFS.",
  "sin verificar": "No se pudo identificar el disco del sistema. Se bloquea por seguridad.",
};

function capacity(bytes: number) {
  return bytes ? (bytes / 1e9).toLocaleString("es", { maximumFractionDigits: 1 }) + " GB" : "—";
}

export function LocalImports({ csrf }: { csrf: string }) {
  const [inventory, setInventory] = useState<Inventory>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState("");

  const load = useCallback(async (signal?: AbortSignal) => {
    setError("");
    try {
      setInventory(await api<Inventory>("/deployments/imports/disks", { signal }));
    } catch (failure) {
      if (!signal?.aborted)
        setError(failure instanceof ApiError ? failure.message : "No se pudo consultar los discos.");
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function change(volume: ImportVolume, action: "mount" | "unmount") {
    if (
      action === "unmount" &&
      !window.confirm(
        "Antes de desmontar, comprueba en Photos que no haya una importación en curso desde este disco. ¿Continuar?",
      )
    )
      return;
    setWorking(volume.uuid);
    setMessage("");
    setError("");
    try {
      await api("/deployments/imports/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ uuid: volume.uuid }),
      });
      setMessage(
        action === "mount"
          ? "Disco montado en solo lectura. En Photos, abre Importar y elige «Importar desde el servidor o un disco conectado»."
          : "Disco desmontado. Ya puedes desconectarlo con seguridad.",
      );
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "No se completó la operación.");
    } finally {
      setWorking("");
      await load();
    }
  }

  const volumes = inventory?.volumes ?? [];
  return (
    <details className="local-imports">
      <summary>Importaciones locales</summary>
      <p>
        Conecta un disco USB con fotos o vídeos y móntalo aquí. Private Server lo monta en modo de solo
        lectura: Photos copia los archivos a su biblioteca y el disco no se modifica.
      </p>
      {inventory && !inventory.ready && (
        <p role="status">
          Falta instalar el servicio de montaje. Vuelve a ejecutar el instalador de Private Server.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!inventory && !error && <p role="status">Buscando discos…</p>}
      {inventory && !volumes.length && <p>No hay discos con un sistema de archivos reconocible.</p>}
      {volumes.length > 0 && (
        <ul>
          {volumes.map((volume) => (
            <li key={volume.uuid} data-state={volume.state}>
              <div>
                <strong>{volume.label || volume.model || volume.device}</strong>
                <span>
                  {[volume.model, volume.bus?.toUpperCase(), volume.fs, capacity(volume.capacity)]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <span>
                  {volume.state} · {stateHelp[volume.state] ?? ""}
                  {volume.folder ? " Carpeta en Photos: " + volume.folder + "." : ""}
                </span>
              </div>
              {volume.state === "disponible" && (
                <button
                  type="button"
                  className="primary"
                  disabled={!inventory?.ready || Boolean(working)}
                  onClick={() => void change(volume, "mount")}
                >
                  {working === volume.uuid ? "Montando…" : "Montar para importar"}
                </button>
              )}
              {volume.state === "montado" && (
                <button
                  type="button"
                  className="secondary"
                  disabled={Boolean(working)}
                  onClick={() => void change(volume, "unmount")}
                >
                  {working === volume.uuid ? "Desmontando…" : "Desmontar y retirar"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="secondary"
        disabled={Boolean(working)}
        onClick={() => void load()}
      >
        Buscar discos
      </button>
    </details>
  );
}
