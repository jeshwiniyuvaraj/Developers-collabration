import { z } from "zod";
import { api } from "../../services/api";
import { emailRule } from "./auth-validation";

const receipt = z.object({ message: z.string() });
const user = z.object({
  id: z.uuid(),
  email: emailRule,
  display_name: z.string(),
  email_verified: z.literal(true),
  session: z.object({
    authenticated_at: z.iso.datetime(),
    idle_expires_at: z.iso.datetime(),
    absolute_expires_at: z.iso.datetime(),
  }),
});
export type CurrentUser = z.output<typeof user>;

type PublicOperation =
  "register" | "verify" | "resend-verification" | "forgot" | "reset";

export const currentUser = (signal?: AbortSignal) =>
  api("/auth/me", user, { signal, reportExpiry: false });
export const logIn = (
  body: { email: string; password: string },
  signal: AbortSignal,
) =>
  api("/auth/login", user, {
    method: "POST",
    body,
    signal,
    reportExpiry: false,
    renewCsrfOnRejection: true,
  });
export const publicSubmit = (
  operation: PublicOperation,
  body: Record<string, string>,
  signal: AbortSignal,
) =>
  api(`/auth/${operation}`, receipt, {
    method: "POST",
    body,
    signal,
    reportExpiry: false,
    renewCsrfOnRejection: true,
  });
export const logOut = (signal: AbortSignal) =>
  api("/auth/logout", receipt, { method: "POST", signal });
export const changePassword = (
  body: {
    current_password: string;
    new_password: string;
    confirm_password: string;
  },
  signal: AbortSignal,
) =>
  api(
    "/auth/change-password",
    receipt.extend({ reauthentication_required: z.boolean() }),
    { method: "POST", body, signal },
  );
