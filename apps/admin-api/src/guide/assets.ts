import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const guideFile = "PRIVATE-SERVER.md";
export const templatesArchive = "plantillas-private-server.tar.gz";
const here = dirname(fileURLToPath(import.meta.url));

/**
 * Release layout keeps the guide in `<release>/api/guide`; the repository keeps it at the root.
 * `PRIVATE_SERVER_GUIDE_DIR` overrides both, for example when the API runs from another directory.
 */
export function guideRoot(
  candidates = process.env.PRIVATE_SERVER_GUIDE_DIR
    ? [process.env.PRIVATE_SERVER_GUIDE_DIR]
    : [join(here, "..", "..", "guide"), join(here, "..", "..", "..", "..")],
) {
  return candidates.find(
    (dir) => existsSync(join(dir, guideFile)) && existsSync(join(dir, "templates")),
  );
}

export async function templateFiles(root: string) {
  const base = join(root, "templates");
  const files: { name: string; body: Buffer }[] = [];
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile())
        files.push({ name: relative(base, path).split(sep).join("/"), body: await readFile(path) });
    }
  }
  await walk(base);
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

function header(name: string, size: number) {
  const block = Buffer.alloc(512);
  if (Buffer.byteLength(name) > 99) throw Error("Nombre demasiado largo en la plantilla.");
  const field = (value: string, offset: number, length: number) =>
    block.write(value, offset, length, "utf8");
  const octal = (value: number, offset: number, length: number) =>
    field(value.toString(8).padStart(length - 1, "0") + "\0", offset, length);
  field(name, 0, 100);
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  field("        ", 148, 8);
  field("0", 156, 1);
  field("ustar\0" + "00", 257, 8);
  const sum = block.reduce((total, byte) => total + byte, 0);
  field(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return block;
}

/** Minimal ustar archive: regular files only, fixed owner and date, so the download is reproducible. */
export function tarGzip(files: { name: string; body: Buffer }[], prefix: string) {
  const parts: Buffer[] = [];
  for (const file of files) {
    parts.push(header(prefix + "/" + file.name, file.body.length), file.body);
    const padding = (512 - (file.body.length % 512)) % 512;
    if (padding) parts.push(Buffer.alloc(padding));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}
