import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import { z } from "zod";
import { runtimeKey, serviceName } from "./contracts.js";
import { identifyInputs } from "./runtime-inputs.js";

type Settings = Record<string, unknown>;
const object = (value: unknown) => z.record(z.string(), z.unknown()).parse(value ?? {});
const allowed = new Set(
  "image build user working_dir command entrypoint environment profiles restart depends_on volumes ports expose healthcheck networks network_mode security_opt cap_drop cpus mem_limit memswap_limit mem_reservation pids_limit tmpfs logging read_only init stop_signal stop_grace_period shm_size labels platform pull_policy tty stdin_open".split(
    " ",
  ),
);
const local = z
  .string()
  .regex(/^(?:\.\/)?(?:[\w-]+\/)*[\w.-]+$/)
  .refine((v) => !v.split("/").includes(".."));
const setup = z.strictObject({
  inputs: z
    .record(
      runtimeKey,
      z.strictObject({
        label: z.string().min(2).max(85),
        help: z.string().min(4).max(320),
        example: z.string().max(180).optional(),
        kind: z
          .enum([
            "text",
            "email",
            "password",
            "secret",
            "uuid",
            "number",
            "flag",
            "origins",
            "file",
            "identifier",
            "url",
            "enum",
          ])
          .default("text"),
        options: z.array(z.string().max(90)).max(16).optional(),
        automatic: z
          .enum([
            "token",
            "uuid",
            "database-owner",
            "database-app",
            "database-migrations",
            "proxy",
            "local",
            "external-file",
          ])
          .optional(),
        default: z.string().max(210).optional(),
        min: z.number().int().min(0).optional(),
        max: z.number().int().positive().optional(),
        group: runtimeKey.optional(),
      }),
    )
    .optional(),
  proxy: z
    .strictObject({
      network: serviceName,
      service: serviceName,
      services: z.array(serviceName).nonempty(),
      key: runtimeKey,
      gateway: runtimeKey.optional(),
    })
    .optional(),
  owners: z.record(serviceName, z.number().int().min(1).max(65534)).optional(),
  prepare: z
    .array(
      z.strictObject({
        service: serviceName,
        args: z
          .array(
            z
              .string()
              .max(188)
              .regex(/^[\w./@-]+$/)
              .refine((a) => !a.includes("..")),
          )
          .min(1)
          .max(12),
      }),
    )
    .max(8)
    .optional(),
  postgres: z
    .strictObject({
      service: serviceName,
      connection: runtimeKey,
      permissions: local.refine((p) => p.endsWith(".sql")),
      migrations: runtimeKey.optional(),
    })
    .optional(),
});
/** Highest `x-private-server` version this engine understands. Absent means version 1. */
export const contractVersion = 2;
export const contract = setup.extend({
  version: z.number().int().min(1).max(contractVersion).optional(),
  temporary: z.array(serviceName).max(32).default([]),
  profiles: z.array(serviceName).default([]),
  migrationCheck: z
    .strictObject({
      task: serviceName,
      args: z
        .array(z.string().regex(/^[a-zA-Z0-9_.-]{1,60}$/))
        .min(1)
        .max(8),
      storage: z.literal("stable"),
    })
    .optional(),
  tasks: z.array(serviceName).default([]),
  web: z.strictObject({ service: serviceName, target: z.number().int().min(1).max(65535) }).optional(),
  origins: runtimeKey.optional(),
  owners: z.record(serviceName, z.number().int().min(1).max(65534)).default({}),
});
function guard(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
/** Separate extension so earlier versions of the panel keep accepting the project. */
const localImports = z.strictObject({
  service: serviceName,
  target: z
    .string()
    .max(160)
    .regex(/^\/(?:[\w.-]+\/)*[\w.-]+$/)
    .refine((v) => !v.split("/").some((p) => p === "." || p === "..")),
  key: runtimeKey,
});
export function analyzeProject(text: string) {
  const doc = parseDocument(text, { strict: true, merge: true, uniqueKeys: true });
  guard(!doc.errors.length && !doc.warnings.length, "Revisa el formato y las claves de Compose.");
  const model = object(doc.toJS({ maxAliasCount: 24 }));
  const version = object(model["x-private-server"]).version;
  guard(
    version === undefined ||
      (typeof version === "number" &&
        Number.isInteger(version) &&
        version >= 1 &&
        version <= contractVersion),
    "El proyecto requiere otra versión del contrato x-private-server. Esta instalación admite hasta la " +
      contractVersion +
      ".",
  );
  const plan = contract.parse(model["x-private-server"] ?? {});
  const imports = localImports.optional().parse(model["x-private-server-imports"]);
  guard(
    Object.keys(model).every(
      (k) => ["name", "services", "networks", "volumes", "version"].includes(k) || k.startsWith("x-"),
    ),
    "El proyecto incluye recursos externos o definiciones sin verificar.",
  );
  const volumes = object(model.volumes);
  for (const [name, v] of Object.entries(volumes)) {
    serviceName.parse(name);
    guard(
      !Object.keys(object(v)).length,
      "Los volúmenes externos o con controlador propio requieren revisión.",
    );
  }
  for (const name of plan.temporary)
    guard(Object.hasOwn(volumes, name), "Volumen temporal desconocido: " + name);
  const networks = object(model.networks);
  for (const [key, n] of Object.entries(networks)) {
    serviceName.parse(key);
    const net = object(n);
    guard(
      !net.external && !net.driver_opts && (!net.driver || net.driver === "bridge"),
      "La red debe pertenecer al proyecto.",
    );
    delete net.ipam;
    delete net.name;
    networks[key] = net;
  }
  const services = object(model.services);
  guard(Object.keys(services).length, "Faltan servicios.");
  const entries: { service: string; target: number }[] = [];
  const profiles = new Set<string>();
  const jobs = new Set(plan.tasks);
  const mounts: { service: string; source: string; target: string }[] = [];
  const bindings: Record<string, Record<string, string>> = {};
  const variables = new Map<
    string,
    {
      name: string;
      secret: boolean;
      required: boolean;
      uses: string[];
      fallback?: string;
      input?: Parameters<typeof identifyInputs>[0][number]["input"];
    }
  >();
  for (const [key, val] of Object.entries(services)) {
    const name = serviceName.parse(key);
    const service = object(val);
    if (service.container_name !== undefined) delete service.container_name;
    if (service.volumes) {
      for (const volume of z.array(z.unknown()).parse(service.volumes)) {
        if (typeof volume === "string")
          guard(
            volume.split(":").length <= 3 && !volume.includes("$"),
            name + " · Origen de montaje no permitido.",
          );
        else
          z.strictObject({
            type: z.literal("volume"),
            source: serviceName,
            target: z.string(),
            read_only: z.boolean().optional(),
          }).parse(volume);
      }
    }
    for (const field of Object.keys(service))
      guard(allowed.has(field) || field.startsWith("x-"), name + " · Opción bloqueada: " + field);
    guard(
      service.network_mode === undefined || service.network_mode === "none",
      name + " · Modo de red no permitido.",
    );
    guard(
      !service.security_opt ||
        z
          .array(z.string())
          .parse(service.security_opt)
          .every((x) => /^no-new-privileges(?::true)?$/.test(x)),
      name + " · Opciones de seguridad incompatibles.",
    );
    if (service.logging) {
      const log = object(service.logging);
      guard(
        ["local", "json-file", "none"].includes(String(log.driver)),
        "Controlador de registro no permitido.",
      );
    }
    if (service.build) {
      const b =
        typeof service.build === "string"
          ? { context: service.build }
          : z
              .strictObject({
                context: z.string().optional(),
                dockerfile: local.optional(),
                args: z.unknown().optional(),
                target: serviceName.optional(),
              })
              .parse(service.build);
      local.parse(b.context ?? ".");
      if (b.dockerfile) guard(!b.dockerfile.includes("$"), "Dockerfile no permitido.");
      service.build = b;
      delete service.image;
    } else
      guard(
        typeof service.image === "string" && /^[a-z0-9][\w./:@-]*$/i.test(service.image),
        name + " · Usa una imagen fija o un contexto local.",
      );
    for (const label of z.array(serviceName).parse(service.profiles ?? [])) profiles.add(label);
    for (const [other, options] of Object.entries(
      Array.isArray(service.depends_on) ? {} : object(service.depends_on),
    )) {
      if (object(options).condition === "service_completed_successfully")
        jobs.add(serviceName.parse(other));
    }
    const attached = service.networks;
    if (attached && !Array.isArray(attached)) {
      const refs = object(attached);
      for (const [n, config] of Object.entries(refs)) {
        const opts = object(config);
        delete opts.ipv4_address;
        delete opts.ipv6_address;
        delete opts.mac_address;
        refs[n] = opts;
      }
      service.networks = refs;
    }
    for (const port of [
      ...z.array(z.unknown()).parse(service.ports ?? []),
      ...z.array(z.unknown()).parse(service.expose ?? []),
    ]) {
      const target = Number(
        typeof port === "object"
          ? object(port).target
          : String(port)
              .split(":")
              .at(-1)
              ?.replace(/\/tcp$/, ""),
      );
      guard(
        Number.isInteger(target) && target >= 1 && target <= 65535,
        name + " · Puerto web TCP inválido.",
      );
      if (!entries.some((x) => x.service === name && x.target === target))
        entries.push({ service: name, target });
    }
    delete service.ports;
    for (const mount of z.array(z.unknown()).parse(service.volumes ?? [])) {
      const [source, target, mode] =
        typeof mount === "string" ? mount.split(":") : [object(mount).source, object(mount).target];
      guard(
        typeof source === "string" &&
          typeof target === "string" &&
          target.startsWith("/") &&
          !target.includes("$") &&
          !target.split("/").includes(".."),
        name + " · Revisa los montajes.",
      );
      if (source.startsWith("./") && mode === "ro") {
        local.parse(source);
        continue;
      }
      guard(
        Object.hasOwn(volumes, source) &&
          (!mode || ["rw", "ro"].includes(String(mode))) &&
          (typeof mount === "string" || object(mount).type === "volume"),
        name + " · Solo se admiten volúmenes administrados o directorios locales de lectura.",
      );
      mounts.push({ service: name, source, target });
    }
    bindings[name] = {};
    for (const match of JSON.stringify(service).matchAll(
      /(?<!\$)\$\{([A-Z_][A-Z_0-9]*)(:?[-+?])?([^}]*)\}|(?<!\$)\$([A-Z_][A-Z_0-9]*)/g,
    )) {
      const k = runtimeKey.parse(match[1] ?? match[4]);
      const variable = variables.get(k) ?? {
        name: k,
        secret: /PASSWORD|TOKEN|SECRET|KEY|URL|DSN|CREDENTIAL/i.test(k),
        required: false,
        uses: [] as string[],
      };
      variable.required ||= !match[2] || match[2].endsWith("?");
      // Only plain, non-sensitive defaults are reported; they are never copied as secrets.
      const fallback = match[2]?.endsWith("-") ? match[3] : undefined;
      if (
        !variable.secret &&
        variable.fallback === undefined &&
        fallback &&
        /^[\w./:@,-]{1,120}$/.test(fallback)
      )
        variable.fallback = fallback;
      if (!variable.uses.includes(name)) variable.uses.push(name);
      variables.set(k, variable);
    }
    services[name] = service;
  }
  for (const job of jobs) guard(Object.hasOwn(services, job), "Tarea desconocida: " + job);
  guard(
    !imports || Object.hasOwn(services, imports.service),
    "El servicio de importaciones locales no existe.",
  );
  if (plan.web && !entries.some((e) => e.service === plan.web?.service && e.target === plan.web.target))
    entries.unshift(plan.web);
  const digest = createHash("sha256").update(text).digest("hex");
  const temporary = new Set(plan.temporary);
  guard(
    !mounts.some((m) => m.service === plan.postgres?.service && temporary.has(m.source)),
    "PostgreSQL necesita un volumen persistente.",
  );
  guard(
    !plan.postgres?.migrations ||
      (variables.get(plan.postgres.migrations)?.secret &&
        plan.postgres.migrations !== plan.postgres.connection),
    "Declara una URL de migraciones distinta de la conexión de la aplicación.",
  );
  return {
    model: { services, volumes, networks },
    digest,
    entries,
    profiles: [...profiles],
    tasks: [...jobs],
    plan,
    imports,
    /** Volumes stored on the external disk. Temporary volumes stay with Docker on the system disk. */
    mounts: mounts.filter((m) => !temporary.has(m.source)),
    allMounts: mounts,
    variables: identifyInputs([...variables.values()], plan, { services }, [...jobs]),
    bindings,
  };
}
/** Mounts kept on the external disk. A volume already stored there never moves on update. */
export function keptMounts(
  project: Pick<ReturnType<typeof analyzeProject>, "allMounts" | "plan">,
  installed: Iterable<string>,
) {
  const kept = new Set(installed);
  const temporary = new Set(project.plan.temporary);
  return project.allMounts.filter((m) => !temporary.has(m.source) || kept.has(m.source));
}
export const selection = setup.extend({
  profiles: z.array(serviceName).max(64).optional(),
  tasks: z.array(serviceName).max(64).optional(),
  web: z
    .strictObject({ service: serviceName, target: z.number().int().min(1).max(65535) })
    .nullable()
    .optional(),
  origins: runtimeKey.optional(),
});
export function selectedProject(text: string, choice: z.infer<typeof selection>, port?: number) {
  const review = analyzeProject(text);
  choice = { ...review.plan, ...choice, tasks: choice.tasks ?? review.tasks };
  const proxy = choice.proxy;
  if (proxy) review.plan.proxy = proxy;
  if (proxy) {
    guard(Object.hasOwn(review.model.networks, proxy.network), "Falta la red del proxy.");
    for (const name of [proxy.service, ...proxy.services]) {
      const networks = object(review.model.services[name]).networks;
      guard(
        Array.isArray(networks)
          ? networks.includes(proxy.network)
          : Object.hasOwn(object(networks), proxy.network),
        "El proxy y el servicio deben compartir la red declarada.",
      );
    }
  }
  for (const [name, uid] of Object.entries(choice.owners ?? {})) {
    guard(Object.hasOwn(review.model.volumes, name), "El volumen no existe.");
    review.plan.owners[name] = uid;
  }
  for (const hook of choice.prepare ?? [])
    guard(Object.hasOwn(review.model.services, hook.service), "Servicio de preparación desconocido.");
  if (choice.postgres) {
    const svc = object(review.model.services[choice.postgres.service]);
    guard(
      /^((docker\.io\/)?library\/)?postgres:\d+(?:[.-][\w.-]+)*$/.test(String(svc.image)),
      "El servicio de permisos debe declarar PostgreSQL.",
    );
    guard(
      review.variables.some((v) => v.name === choice.postgres?.connection && v.secret),
      "Selecciona la URL con los permisos limitados de la aplicación.",
    );
  }
  const profiles = choice.profiles ?? review.plan.profiles;
  const tasks = choice.tasks ?? review.tasks;
  const web = choice.web === undefined ? (review.plan.web ?? review.entries[0]) : choice.web;
  for (const p of profiles) guard(review.profiles.includes(p), "Perfil desconocido.");
  for (const key of tasks)
    guard(
      review.tasks.includes(key),
      "Solo se admiten tareas declaradas o exigidas por una dependencia de finalización.",
    );
  if (new Set(tasks).size !== tasks.length || review.tasks.some((key, i) => tasks[i] !== key))
    throw Error("Conserva las tareas aprobadas en el orden declarado.");
  if (
    review.plan.web &&
    (web?.service !== review.plan.web.service || web.target !== review.plan.web.target)
  )
    throw Error("La entrada web está fijada por el contrato.");
  if (review.plan.origins && choice.origins && choice.origins !== review.plan.origins)
    throw Error("Conserva la variable de orígenes declarada.");
  if (review.plan.profiles.some((key) => !profiles.includes(key)))
    throw Error("Se necesita el perfil declarado por el proyecto.");
  const active = (service: string) => {
    const s = object(review.model.services[service]);
    const list = z.array(serviceName).parse(s.profiles ?? []);
    return !list.length || list.some((p) => profiles.includes(p));
  };
  const required = Object.keys(review.model.services).filter((n) => active(n) && !tasks.includes(n));
  guard(required.length, "Selecciona al menos un servicio permanente.");
  if (web) {
    guard(
      required.includes(web.service) &&
        review.entries.some((e) => e.service === web.service && e.target === web.target),
      "La entrada web debe pertenecer a un servicio activo.",
    );
    object(review.model.services[web.service]);
    const s = review.model.services[web.service] as Settings;
    s.ports = [{ target: web.target, published: String(port), host_ip: "127.0.0.1", protocol: "tcp" }];
  }
  const origins = choice.origins ?? review.plan.origins;
  if (origins)
    guard(
      review.variables.some((v) => v.name === origins),
      "Variable de orígenes desconocida.",
    );
  return { ...review, web, origins, profiles, tasks, required };
}
