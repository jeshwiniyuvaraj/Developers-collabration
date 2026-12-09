import { z } from "zod";
import { isOpaque } from "./auth.crypto.ts";

export const characterCount = (value: string) => [...value].length;
export const hasControl = (value: string) => /[\p{Cc}\p{Cs}]/u.test(value);
export const email = z
  .string()
  .trim()
  .max(254)
  .toLowerCase()
  .pipe(z.email())
  .refine(
    (value) =>
      /^[\x21-\x7e]+$/.test(value) && (value.split("@")[0]?.length ?? 0) <= 64,
  );
export const password = z.string().refine((value) => {
  const length = characterCount(value);
  // Ill-formed UTF-16 cannot round-trip through UTF-8 into the password hash.
  return length >= 12 && length <= 128 && !/[\p{Cs}]/u.test(value);
});
export const displayName = z
  .string()
  .trim()
  .refine(
    (value) =>
      characterCount(value) >= 2 &&
      characterCount(value) <= 50 &&
      !hasControl(value),
  );
export const emptyQuery = z.strictObject({});
const replacement = { new_password: password, confirm_password: password };
const matches = (data: { new_password: string; confirm_password: string }) =>
  data.new_password === data.confirm_password;

export const registerBody = z.strictObject({
  email,
  password,
  display_name: displayName,
});
export const emailBody = z.strictObject({ email });
export const loginBody = z.strictObject({ email, password });
export const tokenBody = z.strictObject({ token: z.unknown().optional() });
export const resetBody = z
  .strictObject({ token: z.unknown().optional(), ...replacement })
  .refine(matches);
export const changeBody = z
  .strictObject({ current_password: password, ...replacement })
  .refine(matches);
export const readToken = (value: unknown) =>
  isOpaque(value) ? value : undefined;
