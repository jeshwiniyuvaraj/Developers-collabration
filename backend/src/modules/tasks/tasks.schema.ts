import { z } from "zod";
import { characterCount, hasControl } from "../auth/auth.schema.ts";
import { nameKey, pageQuery, uuid } from "../workspaces/workspaces.schema.ts";

export const status = z.enum(["backlog", "todo", "in_progress", "done"]);
export const statuses = status.options;
export const priority = z.enum(["low", "medium", "high"]);
export const sprintStatus = z.enum(["planned", "active", "closed"]);
export type Status = z.infer<typeof status>;
export type Priority = z.infer<typeof priority>;
export type SprintStatus = z.infer<typeof sprintStatus>;

const date = z.iso.date().refine((value) => !value.startsWith("0000"));
const version = z.number().int().min(1).max(2147483647);
const normalize = (value: string) => value.trim().normalize("NFC");
const label = (max: number) =>
  z
    .string()
    .refine((value) => !hasControl(value))
    .transform(normalize)
    .refine(
      (value) => characterCount(value) >= 2 && characterCount(value) <= max,
    );
const description = z
  .string()
  .transform((value) => value.replace(/\r\n?/g, "\n").normalize("NFC"))
  .refine((value) => !hasControl(value.replace(/[\n\t]/g, "")))
  .transform((value) => value.trim())
  .refine((value) => characterCount(value) <= 3000)
  .transform((value) => value || null)
  .nullable();

const scope = { workspace_id: uuid, project_id: uuid };
const optionalTaskFields = {
  description: description.optional(),
  assignee_id: uuid.nullable().optional(),
  priority: priority.optional(),
  due_date: date.nullable().optional(),
};
const placement = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("first") }),
    z.strictObject({ kind: z.literal("last") }),
    z.strictObject({
      kind: z.literal("between"),
      before_id: uuid,
      after_id: uuid,
    }),
  ])
  .refine(
    (value) => value.kind !== "between" || value.before_id !== value.after_id,
  );
export type Placement = z.infer<typeof placement>;

export const item = z.strictObject({ id: uuid });
export { pageQuery };
export const taskList = pageQuery
  .extend({
    ...scope,
    view: z.enum(["list", "board"]).default("list"),
    sprint_id: z.union([z.literal("backlog"), uuid]).optional(),
    status: status.optional(),
    priority: priority.optional(),
    assignee_id: z.union([z.literal("unassigned"), uuid]).optional(),
    due_from: date.optional(),
    due_to: date.optional(),
    q: z
      .string()
      .refine((value) => !hasControl(value))
      .transform(normalize)
      .refine((value) => characterCount(value) <= 100)
      .transform((value) => nameKey(value) || undefined)
      .optional(),
  })
  .refine((value) => value.view !== "board" || value.sprint_id !== undefined)
  .refine(
    (value) =>
      !value.due_from || !value.due_to || value.due_from <= value.due_to,
  );
export const taskCreate = z.strictObject({
  ...scope,
  ...optionalTaskFields,
  title: label(150),
  status: z.enum(["backlog", "todo"]).default("backlog"),
});
export const taskPatch = z
  .strictObject({
    ...optionalTaskFields,
    version,
    title: label(150).optional(),
    status: status.optional(),
    sprint_id: uuid.nullable().optional(),
    placement: placement.optional(),
  })
  .refine((value) => Object.keys(value).length > 1);
export const taskDelete = z.strictObject({
  version: z.string().regex(/^\d+$/).transform(Number).pipe(version),
});

const sprintFields = { name: label(100), start_date: date, end_date: date };
export const sprintList = pageQuery.extend({
  ...scope,
  status: sprintStatus.optional(),
});
export const sprintCreate = z
  .strictObject({ ...scope, ...sprintFields })
  .refine((value) => value.start_date <= value.end_date);
export const sprintPatch = z
  .strictObject({ ...sprintFields, status: z.literal("active") })
  .partial()
  .extend({ version })
  .refine((value) => Object.keys(value).length > 1);
export const sprintClose = z.strictObject({ version });

export type TaskList = z.infer<typeof taskList>;
export type TaskCreate = z.infer<typeof taskCreate>;
export type TaskPatch = z.infer<typeof taskPatch>;
export type SprintList = z.infer<typeof sprintList>;
export type SprintCreate = z.infer<typeof sprintCreate>;
export type SprintPatch = z.infer<typeof sprintPatch>;
