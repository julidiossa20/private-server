import type { Express } from "express";
import { z } from "zod";
import { openConfig, sealConfig } from "./config-transfer.js";
import { deploymentName } from "./contracts.js";
import { nativeRequest } from "./project.js";
import { archiveSecret, inspectPersistedSite } from "./recovery-inspection.js";

const payload = z.strictObject({ passphrase: archiveSecret, bundle: z.unknown() });
const format = z.strictObject({
  site: nativeRequest,
  domains: z.array(z.string().max(254)).max(64),
  created: z.iso.datetime(),
});
let active = false;
export const recoveryActive = () => active;
export async function verifiedImport(raw: unknown) {
  const input = payload.extend({ approval: deploymentName }).parse(raw);
  const archive = format.parse(await openConfig(input.passphrase, input.bundle));
  if (archive.site.folder !== input.approval || !archive.site.digest) throw Error();
  // Update preconditions and local proxy assignments belong to the previous machine.
  return nativeRequest.parse({ ...archive.site, replaceCommit: undefined, upstream: undefined });
}
export function registerRecovery(
  app: Express,
  read: (name: string) => Promise<{ site: z.infer<typeof nativeRequest>; domains: string[] }>,
  inUse: (folder: string) => Promise<boolean>,
  attach: (spec: z.infer<typeof nativeRequest>) => Promise<void>,
) {
  app.post("/deployments/recovery/attach", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (active) return res.status(409).json({ error: "Espera a que termine la revisión." });
    active = true;
    try {
      const spec = await verifiedImport(req.body);
      if (await inUse(spec.folder)) throw Error();
      await attach(spec);
      return res.status(202).json({ name: spec.name });
    } catch {
      return res.status(409).json({
        error:
          "Se bloqueó la vinculación. Verifica la revisión exacta, el nombre, las rutas, los permisos, la versión y los contenedores existentes.",
      });
    } finally {
      active = false;
    }
  });
  app.post("/deployments/recovery/export", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const data = z.strictObject({ name: deploymentName, passphrase: archiveSecret }).safeParse(req.body);
    if (!data.success || active)
      return res
        .status(409)
        .json({ error: "Escribe una frase de 16 caracteres o más y espera si hay otra exportación." });
    active = true;
    try {
      const installed = await read(data.data.name);
      if (installed.site.name !== data.data.name) throw Error();
      const snapshot = format.parse({ ...installed, created: new Date().toISOString() });
      const sealed = await sealConfig(data.data.passphrase, snapshot);
      return res.json({ sealed });
    } catch {
      return res.status(422).json({
        error: "No se pudo exportar la configuración protegida. Revisa el despliegue y su tamaño.",
      });
    } finally {
      active = false;
    }
  });
  app.post("/deployments/recovery/inspect", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const data = z
      .union([payload, z.strictObject({ folder: deploymentName, uuid: z.string().uuid() })])
      .safeParse(req.body);
    if (!data.success || active)
      return res.status(400).json({ error: "Revisa los datos de recuperación." });
    active = true;
    try {
      const input = data.data;
      const archive =
        "passphrase" in input
          ? format.parse(await openConfig(input.passphrase, input.bundle))
          : undefined;
      const selected =
        "folder" in input ? input : { folder: archive?.site.folder, uuid: archive?.site.expectedUuid };
      if (!selected.uuid || !selected.folder) throw Error();
      const inventory = await inspectPersistedSite(selected.uuid, selected.folder);
      const used = await inUse(selected.folder);
      const occupied = inventory.volumes.some((v) => v.pg?.active);
      const site = archive?.site;
      return res.json({
        ...inventory,
        used,
        occupied,
        release: site && {
          name: site.name,
          repository: site.source.repository,
          reference: site.source.reference,
          commit: site.source.commit,
          digest: site.digest,
          file: site.source.file,
          fields: Object.keys(site.values).length,
          created: archive.created,
          domains: archive.domains,
        },
      });
    } catch {
      return res.status(409).json({
        error:
          "Comprueba la contraseña, la versión del archivo, el UUID, los permisos y la estructura del disco registrado.",
      });
    } finally {
      active = false;
    }
  });
}
