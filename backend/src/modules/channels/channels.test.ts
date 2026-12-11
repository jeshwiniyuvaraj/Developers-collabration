import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { ChatCursors } from "./channels.cursor.ts";
import { channelName, editMessage, sendMessage } from "./channels.schema.ts";

test("normalizes names and preserves snippet whitespace while rejecting malformed text", () => {
  expect(channelName.parse("  Cafe\u0301  ")).toBe("Café");
  expect(channelName.safeParse("Bad\nname").success).toBe(false);
  const client_message_id = randomUUID();
  expect(
    sendMessage.parse({ client_message_id, body: "  Hello\r\nthere  " }),
  ).toMatchObject({ body: "Hello\nthere", snippet_language: null });
  expect(
    sendMessage.parse({
      client_message_id,
      body: "   const a = 1;\r\n ",
      snippet_language: "javascript",
    }).body,
  ).toBe("   const a = 1;\n ");
  for (const body of [" ", "\0", "\ud800", "é".repeat(4100), "🟢".repeat(2100)])
    expect(sendMessage.safeParse({ client_message_id, body }).success).toBe(
      false,
    );
  expect(
    editMessage.safeParse({ version: 0, body: "text", snippet_language: null })
      .success,
  ).toBe(false);
  expect(
    editMessage.safeParse({
      version: 1,
      body: "text",
      snippet_language: "unknown",
    }).success,
  ).toBe(false);
});

test("chat cursors authenticate actor scope and preserve bigint sequence precision", () => {
  const cursors = new ChatCursors(Buffer.alloc(32, 1).toString("base64url"));
  const binding = ["changes", randomUUID(), randomUUID(), randomUUID()];
  const value = { mode: "sync", lower: "9007199254740993" } as const;
  const encoded = cursors.make(binding, value);
  expect(cursors.read(binding, encoded)).toEqual(value);
  expect(() => cursors.read([...binding, randomUUID()], encoded)).toThrow(
    "invalid or expired",
  );
  expect(() => cursors.read(binding, encoded + "x")).toThrow(
    "invalid or expired",
  );
});
