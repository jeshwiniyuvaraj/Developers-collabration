import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import { invalid } from "../../middleware/errors.ts";
import { equalsSecret } from "../auth/auth.crypto.ts";
import { uuid } from "./workspaces.schema.ts";

const position = z.object({ key: z.string().max(400), id: uuid });
export type Position = z.infer<typeof position>;
export type Pagination = {
  limit?: number | undefined;
  cursor?: string | undefined;
};
export type Page<T> = { items: T[]; next_cursor: string | null };
const nonceBytes = 12;
const tagBytes = 16;

export class WorkspaceCursors {
  private readonly secret: string;
  private readonly positionKey: Buffer;

  constructor(secret: string) {
    this.secret = secret;
    this.positionKey = createHmac("sha256", Buffer.from(secret, "base64url"))
      .update("workspace-cursor-position-v1")
      .digest();
  }

  private signature(scope: string, data: string) {
    return createHmac("sha256", Buffer.from(this.secret, "base64url"))
      .update(JSON.stringify(["workspace-page-v1", scope, data]))
      .digest("base64url");
  }

  private encode(value: Position, protectPosition: boolean) {
    const bytes = Buffer.from(JSON.stringify(value));
    if (!protectPosition) return bytes.toString("base64url");
    const nonce = randomBytes(nonceBytes);
    const cipher = createCipheriv("aes-256-gcm", this.positionKey, nonce);
    const content = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), content]).toString(
      "base64url",
    );
  }

  private decode(data: string, protectPosition: boolean) {
    const bytes = Buffer.from(data, "base64url");
    if (!protectPosition)
      return position.parse(JSON.parse(bytes.toString("utf8")));
    const nonce = bytes.subarray(0, nonceBytes);
    const tag = bytes.subarray(nonceBytes, nonceBytes + tagBytes);
    const cipher = createDecipheriv("aes-256-gcm", this.positionKey, nonce, {
      authTagLength: tagBytes,
    });
    cipher.setAuthTag(tag);
    const content = Buffer.concat([
      cipher.update(bytes.subarray(nonceBytes + tagBytes)),
      cipher.final(),
    ]);
    return position.parse(JSON.parse(content.toString("utf8")));
  }

  async page<T>(
    scope: string[],
    options: Pagination,
    read: (
      after: Position | null,
      count: number,
    ) => Promise<{ item: T; position: Position }[]>,
    protectPosition = false,
  ): Promise<Page<T>> {
    const binding = JSON.stringify(scope);
    let after: Position | null = null;
    if (options.cursor) {
      try {
        const [data, signature, ...extra] = options.cursor.split(".");
        if (
          !data ||
          !signature ||
          extra.length ||
          !equalsSecret(signature, this.signature(binding, data))
        )
          throw invalid();
        after = this.decode(data, protectPosition);
      } catch {
        throw invalid("This page link is invalid. Start from the first page.");
      }
    }
    const limit = options.limit ?? 25;
    const rows = await read(after, limit + 1);
    const last = rows.length > limit ? rows[limit - 1] : undefined;
    const data = last ? this.encode(last.position, protectPosition) : null;
    return {
      items: rows.slice(0, limit).map((row) => row.item),
      next_cursor: data ? `${data}.${this.signature(binding, data)}` : null,
    };
  }
}
