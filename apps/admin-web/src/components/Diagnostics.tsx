import { ClipboardCopy } from "lucide-react";
import { useState } from "react";
import { api, type Host } from "../services/api";
import { formatSize, formatUptime } from "./Dashboard";

type Disk = {
  id: string;
  model?: string;
  capacity: number;
  transport?: string;
  role?: string;
  unformatted?: boolean;
  partitions: { id: string; fs?: string; role?: string }[];
  smart?: { available: boolean; passed?: boolean; temperature?: number; warnings: string[] };
};

const line = (label: string, value: unknown) => label + ": " + (value ?? "sin lectura");

/** Plain-text summary for support; it leaves out UUIDs, serials, addresses, domains and secrets. */
export function Diagnostics({ csrf, host }: { csrf: string; host?: Host }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function build() {
    setBusy(true);
    setNote("");
    const [storage, update, apps, inventory] = await Promise.all([
      api<{ state: string; fs?: string; total?: number; free?: number }>("/storage").catch(
        () => undefined,
      ),
      api<{ installed: { commit: string; builtAt: string } | null; running: boolean }>(
        "/system/updates",
      ).catch(() => undefined),
      api<{ name: string; status: string }[]>("/deployments").catch(() => undefined),
      api<{ disks: Disk[] }>("/deployments/storage/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ segments: [] }),
      }).catch(() => undefined),
    ]);
    const rows = [
      "Diagnóstico de Private Server · " + new Date().toISOString(),
      line("Sistema", host && host.os + " · kernel " + host.kernel),
      line("Tiempo activo", host && formatUptime(host.uptime)),
      line("CPU", host && (host.cpuUsage ?? "?") + " % de " + host.cores + " núcleos"),
      line(
        "RAM disponible",
        host && formatSize(host.memory.available) + " de " + formatSize(host.memory.total),
      ),
      line("Disco del sistema libre", host && formatSize(host.disk?.free)),
      line(
        "Temperatura máxima",
        host?.temperatures.length
          ? Math.max(...host.temperatures.map((t) => t.celsius)) + " °C"
          : undefined,
      ),
      line(
        "Servicios",
        host &&
          Object.entries(host.services)
            .map(([name, state]) => name + "=" + state)
            .join(", "),
      ),
      line(
        "Versión instalada",
        update?.installed && update.installed.commit.slice(0, 7) + " · " + update.installed.builtAt,
      ),
      line("Actualización en curso", update ? (update.running ? "sí" : "no") : undefined),
      line(
        "Almacenamiento",
        storage &&
          storage.state +
            (storage.fs ? " · " + storage.fs : "") +
            (storage.total
              ? " · libre " + formatSize(storage.free) + " de " + formatSize(storage.total)
              : ""),
      ),
      line("Aplicaciones", apps?.map((item) => item.name + "=" + item.status).join(", ") || undefined),
      "Discos detectados:",
      ...(inventory?.disks.map(
        (disk) =>
          "  - " +
          [
            disk.id,
            disk.model ?? "modelo desconocido",
            formatSize(disk.capacity),
            disk.transport ?? "?",
            disk.role ?? "?",
            disk.unformatted
              ? "sin formato"
              : disk.partitions.map((part) => part.id + ":" + (part.fs ?? "sin fs")).join(" "),
            disk.smart
              ? disk.smart.available
                ? "SMART " +
                  (disk.smart.passed === false ? "FALLO" : "correcto") +
                  (disk.smart.temperature ? " " + disk.smart.temperature + " °C" : "") +
                  (disk.smart.warnings.length ? " · " + disk.smart.warnings.join("; ") : "")
                : "SMART sin datos"
              : "SMART sin leer",
          ].join(" · "),
      ) ?? ["  sin lectura"]),
    ];
    const value = rows.join("\n");
    setText(value);
    try {
      await navigator.clipboard.writeText(value);
      setNote("Copiado al portapapeles.");
    } catch {
      setNote("Selecciona el texto y cópialo manualmente.");
    }
    setBusy(false);
  }

  return (
    <section className="settings">
      <p>
        Resumen del estado del servidor para pedir ayuda. No incluye contraseñas, claves, UUID, números
        de serie, direcciones ni dominios.
      </p>
      <div className="power-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void build()}>
          <ClipboardCopy size={16} /> {busy ? "Preparando…" : "Copiar diagnóstico"}
        </button>
        {note && <span role="status">{note}</span>}
      </div>
      {text && (
        <textarea className="diagnostics-output" readOnly value={text} aria-label="Diagnóstico" />
      )}
    </section>
  );
}
