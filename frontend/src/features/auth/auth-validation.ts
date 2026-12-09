import { z } from "zod";

export const count = (value: string) => [...value].length;
export const emailRule = z
  .string()
  .trim()
  .max(254)
  .toLowerCase()
  .pipe(z.email())
  .refine(
    (value) =>
      /^[\x21-\x7e]+$/.test(value) && (value.split("@")[0]?.length ?? 0) <= 64,
  );
export const nameRule = z
  .string()
  .trim()
  .refine(
    (value) =>
      count(value) >= 2 && count(value) <= 50 && !/[\p{Cc}\p{Cs}]/u.test(value),
  );
export const validPassword = (value: string) =>
  count(value) >= 12 && count(value) <= 128 && !/\p{Cs}/u.test(value);
export const passwordHelp = "Use 12–128 characters. Spaces are allowed.";
