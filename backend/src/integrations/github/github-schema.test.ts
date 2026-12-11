import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  providerId,
  providerNumber,
  readProviderJson,
} from "./github.schema.ts";

describe("GitHub provider JSON", () => {
  const wire = z.object({ id: providerNumber });

  it("preserves the full bigint range without converting the ID to Number", () => {
    expect(wire.parse(readProviderJson('{"id":9223372036854775807}')).id).toBe(
      "9223372036854775807",
    );
    expect(
      wire.safeParse(readProviderJson('{"id":9223372036854775808}')).success,
    ).toBe(false);
  });

  it.each(["0", "-1", "1e0", "1.0", '"01"', '"garbage"'])(
    "rejects noncanonical provider ID %s",
    (value) => {
      expect(wire.safeParse(readProviderJson(`{"id":${value}}`)).success).toBe(
        false,
      );
    },
  );

  it("rejects invalid input and overly deep data before projection", () => {
    expect(providerId.safeParse("not an id").success).toBe(false);
    expect(() =>
      readProviderJson("[".repeat(33) + "0" + "]".repeat(33)),
    ).toThrow(SyntaxError);
  });
});
