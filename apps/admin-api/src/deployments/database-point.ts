import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, rename, statfs } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { deploymentName, serviceName } from "./contracts.js";

export function checkDumpSpace(estimated: bigint, available: bigint) {
  if (estimated <= 0n || available < estimated + estimated / 4n + 512n * 1024n ** 2n)
    throw Error("No hay espacio suficiente en el disco interno para resguardar PostgreSQL.");
}

export async function protectDatabase(options: {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  site: string;
  id: string;
  service: string;
  owner: string;
  database: string;
  bytes: bigint;
  external: string;
  roles: string;
}) {
  const { args, cwd, env, site, id, service, owner, database, bytes, external, roles } = options;
  deploymentName.parse(site);
  serviceName.parse(service);
  if (!/^[a-f0-9]{24}$/.test(id) || ![database, owner].every((s) => /^[a-z][a-z0-9_]{0,62}$/.test(s)))
    throw Error();
  const system = await lstat("/");
  const outside = await lstat(external);
  if (outside.dev === system.dev || !outside.isDirectory())
    throw Error("Montaje externo no verificado.");
  let dir = "/";
  for (const piece of ["var", "lib", "private-server-recovery", site, id]) {
    dir = join(dir, piece);
    if (piece === site || piece === "private-server-recovery")
      await mkdir(dir, { mode: 0o700 }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
    if (piece === id) await mkdir(dir, { mode: 0o700 });
    const info = await lstat(dir);
    if (
      !info.isDirectory() ||
      info.uid !== 0 ||
      info.dev !== system.dev ||
      info.mode & 0o022 ||
      ((piece === site || piece === "private-server-recovery" || piece === id) && info.mode & 0o077)
    )
      throw Error("Ruta interna no protegida.");
  }
  const space = await statfs(dir, { bigint: true });
  checkDumpSpace(bytes, space.bavail * space.bsize);
  const file = await open(join(dir, "database.partial"), "wx+", 0o600);
  const run = (cmd: string[]) =>
    spawn("/usr/bin/docker", [...args, "exec", "-T", service, ...cmd], {
      cwd,
      env,
      timeout: 3600000,
      stdio: ["pipe", "pipe", "ignore"],
    });
  const wait = (child: ReturnType<typeof run>) =>
    new Promise<void>((ok, fail) => {
      child.once("error", fail);
      child.once("close", (code) =>
        code === 0 ? ok() : fail(Error("No se pudo verificar el punto PostgreSQL.")),
      );
    });
  try {
    const dump = run(["pg_dump", "-Fc", "--no-password", "-U", owner, "-d", database]);
    dump.stdin.end();
    const finished = wait(dump);
    try {
      await Promise.all([
        finished,
        pipeline(dump.stdout, async (stream) => {
          for await (const chunk of stream) await file.writeFile(chunk);
        }),
      ]);
    } finally {
      if (dump.exitCode === null) dump.kill();
    }
    await file.sync();
    const saved = await file.stat();
    if (!saved.size) throw Error("El archivo de recuperación está vacío.");
    const verify = run(["pg_restore", "--file=/dev/null"]);
    verify.stdout.resume();
    const hash = createHash("sha256");
    const stream = file.createReadStream({ start: 0, autoClose: false });
    stream.on("data", (chunk) => hash.update(chunk as Buffer));
    try {
      await Promise.all([wait(verify), pipeline(stream, verify.stdin)]);
    } finally {
      if (verify.exitCode === null) verify.kill();
    }
    const meta = await open(join(dir, "details.json"), "wx", 0o600);
    try {
      await meta.writeFile(
        JSON.stringify({
          site,
          service,
          database,
          owner,
          roles: JSON.parse(roles),
          bytes: saved.size,
          sha256: hash.digest("hex"),
          created: new Date().toISOString(),
        }),
      );
      await meta.sync();
    } finally {
      await meta.close();
    }
    await rename(join(dir, "database.partial"), join(dir, "database.dump"));
    const folder = await open(dir, "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
    return saved.size;
  } finally {
    await file.close();
  }
}
