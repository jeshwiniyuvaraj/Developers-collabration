import { expect, test } from "vitest";
import { patchProblem } from "./review-patch.ts";
import { reviewBody } from "./reviews.schema.ts";

const revision = {
  expected_head_sha: "A".repeat(40),
  expected_base_sha: "b".repeat(40),
};
test("patch inspection distinguishes missing hunk lines from invalid input", () => {
  expect(patchProblem("@@ -1,2 +1,2 @@\n+new\n-old\n context")).toBeNull();
  expect(patchProblem("@@ -1,2 +1,2 @@\n+new\n-old")).toBe(
    "provider_truncated",
  );
  expect(patchProblem("@@ -1 +1 @@\nnot a hunk line")).toBe("invalid_patch");
  expect(patchProblem("\0@@ -1 +1 @@")).toBe("invalid_patch");
});
test("review variants bind a normalized revision and preserve validated body text", () => {
  expect(
    reviewBody.parse({
      ...revision,
      event: "COMMENT",
      body: "  comment\r\nnext  ",
    }),
  ).toMatchObject({
    expected_head_sha: "a".repeat(40),
    body: "  comment\nnext  ",
  });
  for (const value of [
    { ...revision, event: "approve" },
    { ...revision, event: "REQUEST_CHANGES" },
    { ...revision, event: "COMMENT", body: "  " },
    { ...revision, event: "APPROVE", body: "é".repeat(8193) },
    { ...revision, event: "APPROVE", body: "\0" },
    { ...revision, event: "APPROVE", side: "RIGHT" },
  ])
    expect(reviewBody.safeParse(value).success).toBe(false);
});
