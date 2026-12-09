import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import argon2 from "argon2";
import { rateLimited } from "../../middleware/errors.ts";

export const opaqueSecret = () => randomBytes(32).toString("base64url");
export const tokenDigest = (value: string) =>
  createHash("sha256").update(value).digest();
export const sessionKey = (value: string) => tokenDigest(value).toString("hex");
export const csrfToken = (id: string, secret: string) =>
  createHmac("sha256", Buffer.from(secret, "base64url"))
    .update("csrf:")
    .update(id)
    .digest("base64url");

export const isOpaque = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);

export function equalsSecret(actual: string, expected: string) {
  const bytes = Buffer.from(actual);
  const known = Buffer.from(expected);
  return bytes.length === known.length && timingSafeEqual(bytes, known);
}

export class PasswordWork {
  private active = 0;

  private readonly concurrency: number;

  constructor(concurrency: number) {
    this.concurrency = concurrency;
  }

  private async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) throw rateLimited();
    this.active++;
    try {
      return await job();
    } finally {
      this.active--;
    }
  }

  hash(password: string) {
    return this.run(() =>
      argon2.hash(password, {
        type: argon2.argon2id,
        memoryCost: 19 * 1024,
        timeCost: 2,
        parallelism: 1,
      }),
    );
  }

  verify(hash: string, password: string) {
    return this.run(() => argon2.verify(hash, password));
  }
}
