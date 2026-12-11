import { z } from "zod";
import { characterCount, hasControl } from "../auth/auth.schema.ts";
import {
  memberScope,
  pageQuery,
  scope,
  uuid,
} from "../workspaces/workspaces.schema.ts";

export { memberScope, pageQuery, scope };
export const projectStatus = z.enum([
  "planned",
  "in_progress",
  "on_hold",
  "completed",
]);
export const milestoneStatus = z.enum(["planned", "in_progress", "completed"]);
export const projectRole = z.enum(["lead", "member"]);
const trim = (value: string) => value.trim().normalize("NFC");
const label = z
  .string()
  .refine((value) => !hasControl(value))
  .transform(trim)
  .refine(
    (value) => characterCount(value) >= 2 && characterCount(value) <= 100,
  );
const notes = z
  .string()
  .transform((value) => value.replace(/\r\n?/g, "\n").normalize("NFC"))
  .refine((value) => !hasControl(value.replace(/[\n\t]/g, "")))
  .transform((value) => value.trim())
  .refine((value) => characterCount(value) <= 2000)
  .transform((value) => value || null)
  .nullable();
const date = z.iso.date().refine((value) => !value.startsWith("0000"));
const options = {
  name: label,
  description: notes.optional(),
  deadline: date.nullable().optional(),
};
const initial = z.literal("planned").optional();
const nonempty = (value: object) => Object.keys(value).length > 0;

export const list = pageQuery
  .extend({
    workspace_id: uuid,
    q: z
      .string()
      .refine((value) => !hasControl(value))
      .transform(trim)
      .refine((value) => characterCount(value) <= 100)
      .transform((value) => value || undefined)
      .optional(),
    archive_state: z.enum(["active", "archived", "all"]).default("active"),
    status: projectStatus.optional(),
    deadline_from: date.optional(),
    deadline_to: date.optional(),
  })
  .refine(
    (value) =>
      !value.deadline_from ||
      !value.deadline_to ||
      value.deadline_from <= value.deadline_to,
    { path: ["deadline_to"] },
  );
export const create = z.strictObject({
  workspace_id: uuid,
  ...options,
  status: initial,
});
export const update = z
  .strictObject({ ...options, status: projectStatus })
  .partial()
  .refine(nonempty);
export const assign = z.strictObject({
  member_id: uuid,
  role: projectRole.default("member"),
});
export const changeRole = z.strictObject({ role: projectRole });
export const milestoneCreate = z.strictObject({
  title: label,
  due_date: date,
  status: initial,
});
export const milestoneUpdate = z
  .strictObject({ title: label, due_date: date, status: milestoneStatus })
  .partial()
  .refine(nonempty);

export type ProjectStatus = z.infer<typeof projectStatus>;
export type MilestoneStatus = z.infer<typeof milestoneStatus>;
export type ProjectRole = z.infer<typeof projectRole>;
export type ProjectList = z.infer<typeof list>;
export type ProjectCreate = z.infer<typeof create>;
export type ProjectUpdate = z.infer<typeof update>;
export type MilestoneCreate = z.infer<typeof milestoneCreate>;
export type MilestoneUpdate = z.infer<typeof milestoneUpdate>;
