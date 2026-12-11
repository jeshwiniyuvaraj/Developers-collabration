import { HttpError } from "../../middleware/errors.ts";
import type { Role } from "../workspaces/workspaces.schema.ts";
import type {
  MilestoneStatus,
  ProjectRole,
  ProjectStatus,
} from "./projects.schema.ts";

export const projectMissing = () =>
  new HttpError(
    404,
    "PROJECT_RESOURCE_NOT_FOUND",
    "This project resource is unavailable.",
  );
export const projectDenied = () =>
  new HttpError(
    403,
    "PROJECT_ACTION_DENIED",
    "You cannot perform this project action.",
  );
export const projectConflict = (code: string, message: string) =>
  new HttpError(409, code, message);

export function projectPresent<T>(value: T | undefined): T {
  if (value === undefined) throw projectMissing();
  return value;
}
export function canCreateProject(role: Role) {
  return role === "owner" || role === "admin";
}
export function projectAccess(workspace: Role, assignment: ProjectRole | null) {
  const elevated = canCreateProject(workspace);
  return {
    visible: elevated || assignment !== null,
    manager: elevated || assignment === "lead",
    owner: workspace === "owner",
  };
}
export function requireActive(archived: Date | null) {
  if (archived !== null)
    throw projectConflict(
      "PROJECT_ARCHIVED",
      "This project has been archived.",
    );
}

const projectTransitions: Record<ProjectStatus, readonly ProjectStatus[]> = {
  planned: ["in_progress", "on_hold"],
  in_progress: ["on_hold", "completed"],
  on_hold: ["planned", "in_progress"],
  completed: ["in_progress"],
};
const milestoneTransitions: Record<
  MilestoneStatus,
  readonly MilestoneStatus[]
> = {
  planned: ["in_progress", "completed"],
  in_progress: ["planned", "completed"],
  completed: ["in_progress"],
};
export function checkProjectStatus(
  from: ProjectStatus,
  to: ProjectStatus | undefined,
) {
  if (to && to !== from && !projectTransitions[from].includes(to))
    throw projectConflict(
      "PROJECT_STATUS_CONFLICT",
      "Choose a status available from the current project status.",
    );
}
export function checkMilestoneStatus(
  from: MilestoneStatus,
  to: MilestoneStatus | undefined,
) {
  if (to && to !== from && !milestoneTransitions[from].includes(to))
    throw projectConflict(
      "MILESTONE_STATUS_CONFLICT",
      "Choose a status available from the current milestone status.",
    );
}
