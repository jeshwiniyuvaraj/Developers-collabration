import type { SprintProgressRow, TaskRow } from "./tasks.repository.ts";

export type TaskContext = {
  workspace: string;
  user: string;
  manager: boolean;
  active: boolean;
};

export function taskDto(row: TaskRow, context: TaskContext) {
  const {
    id,
    project_id,
    sprint_id,
    assignee_id,
    created_by,
    title,
    description,
    status,
    priority,
    due_date,
    version,
    created_at,
    updated_at,
    sprint_status,
  } = row;
  const editable = context.active && sprint_status !== "closed";
  const manager = editable && context.manager;
  const contributor =
    editable && (context.manager || assignee_id === context.user);
  return {
    id,
    workspace_id: context.workspace,
    project_id,
    sprint_id,
    assignee_id,
    created_by,
    title,
    description,
    status,
    priority,
    due_date,
    version,
    created_at,
    updated_at,
    actions: {
      edit_details: contributor,
      assign: manager,
      edit_schedule_priority: manager,
      move_status: contributor,
      reorder: contributor,
      move_sprint: manager,
      delete: manager,
      view_events: true,
    },
  };
}

export function sprintDto(row: SprintProgressRow, context: TaskContext) {
  const {
    id,
    project_id,
    name,
    start_date,
    end_date,
    status,
    version,
    created_by,
    created_at,
    updated_at,
    closed_at,
    completed_task_count,
    total_eligible_task_count,
    as_of,
  } = row;
  const edit = context.active && context.manager && status !== "closed";
  return {
    id,
    workspace_id: context.workspace,
    project_id,
    name,
    start_date,
    end_date,
    status,
    version,
    created_by,
    created_at,
    updated_at,
    closed_at,
    progress: {
      completed_task_count:
        row.closed_completed_task_count ?? completed_task_count,
      total_eligible_task_count:
        row.closed_total_eligible_task_count ?? total_eligible_task_count,
      basis: closed_at ? "at_closure" : "current",
      as_of: closed_at ?? as_of,
    },
    actions: {
      edit,
      activate: edit && status === "planned",
      close: edit && status === "active",
    },
  };
}
