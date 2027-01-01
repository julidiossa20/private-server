import { readFile } from "node:fs/promises";
import { arch } from "node:os";
import { contractVersion } from "../deployments/compose-review.js";
import { getMetrics } from "../metrics.js";
import { type DiskStatus, inspectExternalStorage } from "../storage.js";

const architectures: Record<string, string> = { x64: "amd64", arm64: "arm64", arm: "arm", ia32: "386" };
const cpuFlags = ["sse4_2", "avx", "avx2", "avx512f", "aes"];
const packages = {
  engine: ["docker-ce", "docker.io"],
  compose: ["docker-compose-plugin", "docker-compose-v2", "docker-compose"],
};

/** Installed versions from the dpkg database. The API has no Docker socket and never runs Docker. */
export function packageVersions(status: string) {
  const installed = new Map<string, string>();
  for (const block of status.split(/\n\n+/)) {
    const name = /^Package: (\S+)$/m.exec(block)?.[1];
    const version = /^Version: (\S+)$/m.exec(block)?.[1];
    if (name && version && /^Status: .* installed$/m.test(block)) installed.set(name, version);
  }
  const pick = (names: string[]) => {
    const name = names.find((n) => installed.has(n));
    return name ? { package: name, version: installed.get(name) } : null;
  };
  return { engine: pick(packages.engine), compose: pick(packages.compose) };
}

async function processorFlags() {
  const info = await readFile("/proc/cpuinfo", "utf8").catch(() => "");
  const flags = new Set(/^flags\s*:\s*(.*)$/m.exec(info)?.[1]?.split(/\s+/) ?? []);
  return cpuFlags.filter((flag) => flags.has(flag));
}

/** Live, non-sensitive description of the server for project authors. No hostname, IP, path or key. */
export async function serverCapabilities() {
  const [metrics, flags, status, external] = await Promise.all([
    getMetrics(),
    processorFlags(),
    readFile("/var/lib/dpkg/status", "utf8").catch(() => ""),
    inspectExternalStorage().catch((): DiskStatus => ({ state: "desconocido" })),
  ]);
  const docker = packageVersions(status);
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    platform: {
      os: metrics.os,
      kernel: metrics.kernel,
      architecture: architectures[arch()] ?? arch(),
      processor: { model: metrics.processor, cores: metrics.cores, flags },
      memory: metrics.memory,
      systemDisk: metrics.disk,
    },
    docker: {
      engine: docker.engine?.version ?? null,
      compose: docker.compose?.version ?? null,
      service: metrics.services.docker,
      source: "Paquetes instalados del sistema",
    },
    storage: {
      external: {
        state: external.state,
        total: external.total ?? null,
        free: external.free ?? null,
      },
      types: [
        {
          kind: "volume",
          description: "Volumen con nombre en el disco externo verificado. Persistente.",
        },
        {
          kind: "temporary",
          description: "Volumen declarado en `temporary`. Disco del sistema, no persistente.",
        },
        {
          kind: "repository",
          description: "Directorio `./ruta` del repositorio montado en solo lectura.",
        },
        {
          kind: "imports",
          description: "Discos conectados en solo lectura con `x-private-server-imports`.",
        },
      ],
    },
    publishing: {
      protocol: "https",
      tls: ["TLSv1.2", "TLSv1.3"],
      suffixes: [".home.arpa", ".lan", ".internal"],
      entriesPerProject: 1,
      binding: "127.0.0.1",
      certificates:
        "CA privada del servidor · hoja de 365 días con SAN y serverAuth · renovación automática",
      internet: false,
    },
    contract: {
      extension: "x-private-server",
      version: contractVersion,
      supported: Array.from({ length: contractVersion }, (_, i) => i + 1),
      extensions: ["x-private-server", "x-private-server-imports"],
      compose: "Compose Specification sin recursos externos",
    },
  };
}
