import { FolderOpen, HardDrive, ScanSearch } from "lucide-react";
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
type Inspection = {
  total: number;
  free: number;
  folders: { name: string; files: number; media: number; bytes: number }[];
  media: { photos: number; videos: number; bytes: number };
  oversized: number;
  unsupported: number;
  skipped: number;
  complete: boolean;
};

const stateHelp: Record<string, string> = {
  disponible: "Listo para montar en modo de solo lectura.",
  montado: "Visible en Photos. Desmóntalo antes de desconectarlo.",
  sistema: "Disco del sistema. Nunca se ofrece para importar.",
  almacenamiento: "Almacenamiento principal de Private Server.",
  "en uso": "Ya está montado por otro servicio.",
  "no compatible": "Formato no compatible. Usa ext4, exFAT, FAT32 o NTFS.",
  "sin verificar": "No se pudo identificar el disco del sistema. Se bloquea por seguridad.",
};

function size(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const power = Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3));
  return (bytes / 1000 ** power).toLocaleString("es", { maximumFractionDigits: 1 }) + " " + units[power];
}

function Analysis({ result }: { result: Inspection }) {
  const used = result.total - result.free;
  return (
    <div className="import-analysis">
      <div className="import-space">
        <span>
          {size(used)} usados de {size(result.total)} · {size(result.free)} libres
        </span>
        <progress value={used} max={result.total || 1} aria-label="Ocupación del disco" />
      </div>
      <dl>
        <div>
          <dt>Fotos compatibles</dt>
          <dd>{result.media.photos.toLocaleString("es")}</dd>
        </div>
        <div>
          <dt>Vídeos compatibles</dt>
          <dd>{result.media.videos.toLocaleString("es")}</dd>
        </div>
        <div>
          <dt>Tamaño a importar</dt>
          <dd>{size(result.media.bytes)}</dd>
        </div>
        <div>
          <dt>Se omitirán</dt>
          <dd>{(result.unsupported + result.oversized).toLocaleString("es")}</dd>
        </div>
      </dl>
      {(result.oversized > 0 || result.skipped > 0 || !result.complete) && (
        <ul className="import-notes">
          {result.oversized > 0 && (
            <li>{result.oversized} archivos superan 2 GiB, el límite por archivo de Photos.</li>
          )}
          {result.skipped > 0 && (
            <li>{result.skipped} carpetas o archivos no se pudieron leer o están en otro disco.</li>
          )}
          {!result.complete && (
            <li>El disco es muy grande: el análisis se detuvo antes de recorrerlo entero.</li>
          )}
        </ul>
      )}
      {result.folders.length > 0 && (
        <div className="resource-list">
          <table>
            <thead>
              <tr>
                <th>Carpeta</th>
                <th>Archivos</th>
                <th>Compatibles</th>
                <th>Tamaño</th>
              </tr>
            </thead>
            <tbody>
              {result.folders.map((folder) => (
                <tr key={folder.name}>
                  <td>{folder.name === "." ? "Raíz del disco" : folder.name}</td>
                  <td>{folder.files.toLocaleString("es")}</td>
                  <td>{folder.media.toLocaleString("es")}</td>
                  <td>{size(folder.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function LocalImports({ csrf }: { csrf: string }) {
  const [inventory, setInventory] = useState<Inventory>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState("");
  const [analyses, setAnalyses] = useState<Record<string, Inspection>>({});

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

  const post = <T,>(path: string, uuid: string) =>
    api<T>("/deployments/imports/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify({ uuid }),
    });

  async function inspect(volume: ImportVolume) {
    setWorking(volume.uuid + ":inspect");
    setError("");
    try {
      const result = await post<Inspection>("inspect", volume.uuid);
      setAnalyses((current) => ({ ...current, [volume.uuid]: result }));
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "No se pudo analizar el disco.");
    } finally {
      setWorking("");
    }
  }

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
      await post(action, volume.uuid);
      if (action === "unmount") setAnalyses(({ [volume.uuid]: _removed, ...rest }) => rest);
      setMessage(
        action === "mount"
          ? "Disco montado en solo lectura. Analízalo aquí y después importa desde Photos."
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
    <details className="local-imports" open={volumes.some((volume) => volume.state === "montado")}>
      <summary>Importar desde USB o disco externo</summary>
      <p>
        Conecta el disco, móntalo en solo lectura y analiza qué contiene. La importación la realiza la
        propia aplicación de destino con su proceso oficial: los archivos se copian uno a uno a su
        biblioteca en TerraMaster, sin pasar por el disco interno, y el disco original nunca se modifica.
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
          {volumes.map((volume) => {
            const analysis = analyses[volume.uuid];
            return (
              <li key={volume.uuid} data-state={volume.state}>
                <div className="import-head">
                  <HardDrive size={20} aria-hidden="true" />
                  <div>
                    <strong>{volume.label || volume.model || volume.device}</strong>
                    <span>
                      {[volume.model, volume.bus?.toUpperCase(), volume.fs, size(volume.capacity)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <span>
                      {volume.state} · {stateHelp[volume.state] ?? ""}
                    </span>
                  </div>
                  <div className="import-actions">
                    {volume.state === "disponible" && (
                      <button
                        type="button"
                        className="primary"
                        disabled={!inventory?.ready || Boolean(working)}
                        onClick={() => void change(volume, "mount")}
                      >
                        {working === volume.uuid ? "Montando…" : "Montar en solo lectura"}
                      </button>
                    )}
                    {volume.state === "montado" && (
                      <>
                        <button
                          type="button"
                          className="secondary"
                          disabled={Boolean(working)}
                          onClick={() => void inspect(volume)}
                        >
                          <ScanSearch size={16} />{" "}
                          {working === volume.uuid + ":inspect" ? "Analizando…" : "Analizar contenido"}
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          disabled={Boolean(working)}
                          onClick={() => void change(volume, "unmount")}
                        >
                          {working === volume.uuid ? "Desmontando…" : "Desmontar y retirar"}
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {analysis && <Analysis result={analysis} />}
                {volume.state === "montado" && (
                  <div className="import-destination">
                    <h4>
                      <FolderOpen size={16} /> Destino
                    </h4>
                    <dl className="import-targets">
                      <div>
                        <dt>Photos</dt>
                        <dd>Disponible: fotos JPG y PNG y vídeos MP4 de hasta 2 GiB.</dd>
                      </div>
                      <div data-disabled="true">
                        <dt>Documents</dt>
                        <dd>
                          No disponible: todavía no ofrece importación desde un disco del servidor. Usa
                          su subida habitual.
                        </dd>
                      </div>
                    </dl>
                    <ol>
                      <li>
                        Entra en Photos con la cuenta que debe recibir los archivos: la importación se
                        guarda en la biblioteca de esa persona.
                      </li>
                      <li>
                        Abre Importar y elige «Importar desde el servidor o un disco conectado». El disco
                        aparece como <code>{volume.folder}</code>; puedes elegirlo entero o algunas
                        carpetas.
                      </li>
                      <li>
                        Photos muestra el avance por archivo, omite lo no compatible, registra errores,
                        permite reintentar o cancelar y guarda cada importación en su historial para
                        revisarla.
                      </li>
                      <li>Cuando termine, vuelve aquí y desmonta el disco antes de desconectarlo.</li>
                    </ol>
                  </div>
                )}
              </li>
            );
          })}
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
