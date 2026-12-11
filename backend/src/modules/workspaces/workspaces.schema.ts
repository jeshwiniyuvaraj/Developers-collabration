import { z } from "zod";
import { characterCount, email, hasControl } from "../auth/auth.schema.ts";
import { isOpaque } from "../auth/auth.crypto.ts";

export const uuid = z.uuid().transform((value) => value.toLowerCase());
export const role = z.enum(["owner", "admin", "member"]);
export const inviteRole = z.enum(["admin", "member"]);
export type Role = z.infer<typeof role>;
export type InviteRole = z.infer<typeof inviteRole>;

const name = z
  .string()
  .trim()
  .refine(
    (value) =>
      characterCount(value) >= 2 &&
      characterCount(value) <= 80 &&
      !hasControl(value),
  );
const slug = z
  .string()
  .trim()
  .min(3)
  .max(63)
  .regex(/^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/)
  .transform((value) => value.toLowerCase());
const description = z
  .string()
  .refine(
    (value) =>
      characterCount(value) <= 500 &&
      !hasControl(value.replace(/[\r\n\t]/g, "")),
  )
  .nullable();
const limit = z
  .string()
  .regex(/^(?:[1-9][0-9]?|100)$/)
  .transform(Number);
const cursor = z.string().min(1).max(2048);
const page = { limit: limit.optional(), cursor: cursor.optional() };
const q = z
  .string()
  .trim()
  .refine((value) => characterCount(value) <= 100 && !hasControl(value))
  .optional();

export const scope = z.strictObject({ id: uuid });
export const memberScope = scope.extend({ userId: uuid });
export const teamScope = scope.extend({ teamId: uuid });
export const teamMemberScope = teamScope.extend({ userId: uuid });
export const listQuery = z.strictObject({ ...page, q });
export const pageQuery = z.strictObject(page);
export const memberQuery = pageQuery.extend({ role: role.optional() });
export const invitationQuery = pageQuery.extend({
  role: inviteRole.optional(),
});
export const detailQuery = z.union([
  z.strictObject({}),
  z.strictObject({
    include: z.literal("activity"),
    activity_cursor: cursor.optional(),
    activity_limit: limit.optional(),
  }),
]);
export const workspaceCreate = z.strictObject({ name, slug });
export const workspaceUpdate = workspaceCreate
  .partial()
  .refine((value) => value.name !== undefined || value.slug !== undefined);
export const teamCreate = z.strictObject({
  name,
  description: description.optional(),
});
export const teamUpdate = teamCreate
  .partial()
  .refine(
    (value) => value.name !== undefined || value.description !== undefined,
  );
export const teamAssignment = z.strictObject({ user_id: uuid });
export const memberUpdate = z.union([
  z.strictObject({ role }),
  z.strictObject({ action: z.literal("transfer_ownership") }),
]);
export const inviteCreate = z.strictObject({ email, role: inviteRole });
export const inviteResolve = z.strictObject({
  token: z.string().refine(isOpaque),
});
export const nameKey = (value: string) =>
  value.normalize("NFC").toLowerCase().normalize("NFC");
