import { expect, test } from "vitest";
import { email, password, readToken, registerBody } from "./auth.schema.ts";
import { isOpaque, opaqueSecret } from "./auth.crypto.ts";
import { profilePatch } from "../profile/profile.schema.ts";

test("canonicalizes email and preserves original password characters", () => {
  expect(email.parse("  Dev+one@Example.TEST  ")).toBe("dev+one@example.test");
  expect(email.safeParse("Dev <dev@example.test>").success).toBe(false);
  expect(email.safeParse("développeur@example.test").success).toBe(false);
  expect(password.parse("  🚀🚀🚀🚀🚀🚀🚀🚀  ")).toBe("  🚀🚀🚀🚀🚀🚀🚀🚀  ");
  expect(password.safeParse("a".repeat(129)).success).toBe(false);
  expect(
    registerBody.safeParse({
      email: "dev@example.test",
      password: "long password",
      display_name: "a\u0000b",
    }).success,
  ).toBe(false);
});

test("accepts only canonical issued opaque tokens", () => {
  const value = opaqueSecret();
  expect(isOpaque(readToken(value))).toBe(true);
  expect(readToken(value.slice(0, 42) + "B")).toBeUndefined();
  expect(readToken(value + "=")).toBeUndefined();
});

test("requires approved destinations and canonical unique skills", () => {
  const schema = profilePatch(["https://images.example.test"]);
  expect(schema.safeParse({}).success).toBe(false);
  expect(
    schema.safeParse({ avatar_url: "https://unapproved.example.test/a" })
      .success,
  ).toBe(false);
  expect(
    schema.safeParse({ github_url: "https://github.com/settings" }).success,
  ).toBe(false);
  expect(schema.safeParse({ skills: ["Ａ", "a"] }).success).toBe(false);
  expect(schema.parse({ skills: [" TypeScript "], bio: "\n" })).toEqual({
    skills: ["typescript"],
    bio: null,
  });
});
