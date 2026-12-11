import { HttpError } from "../../middleware/errors.ts";
import type { InviteRole, Role } from "./workspaces.schema.ts";

export const missing = () =>
  new HttpError(
    404,
    "WORKSPACE_RESOURCE_NOT_FOUND",
    "This resource is unavailable.",
  );
export const denied = () =>
  new HttpError(
    403,
    "WORKSPACE_ACTION_DENIED",
    "You do not have permission to do that.",
  );
export const conflict = (code: string, message: string) =>
  new HttpError(409, code, message);
export const canInvite = (role: Role, grant: InviteRole) =>
  role === "owner" || (role === "admin" && grant === "member");

export function present<T>(value: T | undefined): T {
  if (value === undefined) throw missing();
  return value;
}

export function allow(role: Role, access: "member" | "manager" | "owner") {
  if (
    access === "owner"
      ? role !== "owner"
      : access === "manager" && role === "member"
  )
    throw denied();
}

export function mapConstraint(
  error: unknown,
  constraint: string,
  mapped: HttpError,
): never {
  if (
    typeof error === "object" &&
    error !== null &&
    "constraint" in error &&
    error.constraint === constraint
  )
    throw mapped;
  throw error;
}

export function mapDependency(error: unknown, mapped: HttpError): never {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23503"
  )
    throw mapped;
  throw error;
}
