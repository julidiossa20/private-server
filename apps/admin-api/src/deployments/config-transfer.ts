import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { z } from "zod";

const armor = z.strictObject({
  version: z.literal(1),
  salt: z.base64().length(24),
  iv: z.base64().length(16),
  tag: z.base64().length(24),
  data: z.base64().min(4).max(13000),
});
const purpose = Buffer.from("Private Server configuration v1", "utf8");
const derive = (secret: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(secret, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 96 * 1024 ** 2 }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });

export async function sealConfig(secret: string, configuration: unknown) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await derive(secret, salt);
  const raw = Buffer.from(JSON.stringify(configuration));
  try {
    if (raw.length > 9600) throw Error("La configuración supera la capacidad del archivo.");
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(purpose);
    const data = Buffer.concat([cipher.update(raw), cipher.final()]);
    return {
      version: 1,
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    };
  } finally {
    raw.fill(0);
    key.fill(0);
  }
}

export async function openConfig(secret: string, value: unknown): Promise<unknown> {
  const input = armor.parse(value);
  const bytes = Buffer.from(input.data, "base64");
  const salt = Buffer.from(input.salt, "base64");
  const tag = Buffer.from(input.tag, "base64");
  const iv = Buffer.from(input.iv, "base64");
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw Error();
  const key = await derive(secret, salt);
  try {
    const cipher = createDecipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(purpose);
    cipher.setAuthTag(tag);
    const raw = cipher.update(bytes);
    try {
      cipher.final();
      return JSON.parse(raw.toString("utf8"));
    } finally {
      raw.fill(0);
    }
  } finally {
    key.fill(0);
  }
}
