import { createHmac } from "node:crypto";
import { expect, test } from "vitest";
import {
  branch,
  providerNumber,
  readProviderJson,
} from "../../integrations/github/github.schema.ts";
import { normalizeDelivery, verifySignature } from "./github-webhook.ts";
import { filePath, fileQuery } from "./repositories.schema.ts";

test("provider IDs retain numeric precision and stay within the storage domain", () => {
  const parsed = readProviderJson('{"id":9007199254740993}');
  expect(parsed).toEqual({ id: "9007199254740993" });
  expect(providerNumber.parse("9223372036854775807")).toBe(
    "9223372036854775807",
  );
  expect(providerNumber.safeParse("9223372036854775808").success).toBe(false);
});

test("valid branches and paths are distinct from revision expressions and encoded traversal", () => {
  expect(branch.safeParse("feature/client-ui").success).toBe(true);
  expect(branch.safeParse("main~1").success).toBe(false);
  expect(branch.safeParse("a/[b").success).toBe(false);
  expect(filePath.safeParse("docs/Notes & ideas.md").success).toBe(true);
  for (const path of [
    "/README.md",
    "docs/../a",
    "a\\b",
    "a/%252f",
    "a//b",
    "a\u0000b",
  ])
    expect(filePath.safeParse(path).success).toBe(false);
  expect(fileQuery.safeParse({ commit_sha: "a".repeat(40) }).success).toBe(
    false,
  );
});

test("webhook verification authenticates the exact raw bytes and stores a minimal projection", () => {
  const payload = Buffer.from(
    '{ "ref": "refs/heads/main", "deleted":false,"forced":true,"installation":{"id":9},"repository":{"id":11},"private":"omit" }',
  );
  const secret = "synthetic test credential";
  const signature =
    "sha256=" + createHmac("sha256", secret).update(payload).digest("hex");
  expect(() => verifySignature(payload, signature, secret)).not.toThrow();
  expect(() =>
    verifySignature(
      Buffer.concat([payload, Buffer.from("\n")]),
      signature,
      secret,
    ),
  ).toThrow();
  expect(() => verifySignature(payload, undefined, secret)).toThrow();
  expect(normalizeDelivery("push", payload)).toEqual({
    action: null,
    install: "9",
    repo: "11",
    payload: { ref: "refs/heads/main", deleted: false, forced: true },
    gate: false,
    lifecycle: false,
  });
  expect(
    normalizeDelivery(
      "pull_request_review",
      Buffer.from('{"action":"submitted"}'),
    ).payload,
  ).toBeNull();
});
