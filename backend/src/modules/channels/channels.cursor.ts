import { createHmac } from "node:crypto";
import { z } from "zod";
import { invalid } from "../../middleware/errors.ts";
import { equalsSecret } from "../auth/auth.crypto.ts";
import { uuid } from "../workspaces/workspaces.schema.ts";

const seq = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,18})$/)
  .refine((value) => BigInt(value) <= 9223372036854775807n);
const position = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("catalog"),
    at: z.iso.datetime({ offset: true }),
    id: uuid,
  }),
  z.object({ mode: z.literal("history"), upper: seq, before: seq }),
  z.object({ mode: z.literal("sync"), lower: seq }),
  z.object({ mode: z.literal("changes"), upper: seq, lower: seq }),
]);
type Cursor = z.infer<typeof position>;
export class ChatCursors {
  private readonly secret: Buffer;
  constructor(secret: string) {
    this.secret = Buffer.from(secret, "base64url");
  }
  private sign(binding: string[], body: string) {
    return createHmac("sha256", this.secret)
      .update(JSON.stringify(["chat-cursor-v1", binding, body]))
      .digest("base64url");
  }
  make(binding: string[], cursor: Cursor) {
    const encoded = Buffer.from(
      JSON.stringify({ until: Date.now() + 86_400_000, cursor }),
    ).toString("base64url");
    return encoded + "." + this.sign(binding, encoded);
  }
  read(binding: string[], cursor: string) {
    try {
      const [body, signature, ...extra] = cursor.split(".");
      if (
        !body ||
        !signature ||
        extra.length ||
        !equalsSecret(signature, this.sign(binding, body))
      )
        throw invalid();
      const value = z
        .object({ until: z.number().int(), cursor: position })
        .parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
      if (value.until <= Date.now()) throw invalid();
      return value.cursor;
    } catch {
      throw invalid("This conversation cursor is invalid or expired.");
    }
  }
}
