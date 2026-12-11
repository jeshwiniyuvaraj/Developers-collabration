import type { Pool, PoolClient } from "pg";
import { invalid } from "../../middleware/errors.ts";
import type {
  ProjectActor,
  ProjectsService,
} from "../projects/projects.service.ts";
import type { Status } from "./tasks.schema.ts";
import { taskReadSnapshot } from "./tasks.scope.ts";

type Scope = { workspace_id: string; project_id: string };
type CurrentTaskFact = {
  id: string;
  sprint_id: string | null;
  status: Status;
  due_date: string | null;
  assignee_id: string | null;
};
type CompletionFact = {
  id: string;
  task_id: string;
  created_at: string;
  deleted_at: Date | null;
};
type CompletionBoundary = { created_at: string; id: string };

function facts(client: PoolClient, project: string) {
  return {
    async currentPage(after?: string) {
      const { rows } = await client.query<CurrentTaskFact>(
        `SELECT id,sprint_id,status,to_char(due_date,'YYYY-MM-DD') AS due_date,assignee_id
         FROM codesync.tasks WHERE project_id=$1 AND deleted_at IS NULL
           AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 101`,
        [project, after],
      );
      const items = rows.slice(0, 100);
      return {
        items,
        next: rows.length > 100 ? (items.at(-1)?.id ?? null) : null,
      };
    },
    async currentByStatus() {
      const result = await client.query<{ status: Status; task_count: number }>(
        `SELECT status,count(*)::int AS task_count FROM codesync.tasks
         WHERE project_id=$1 AND deleted_at IS NULL GROUP BY status`,
        [project],
      );
      return result.rows;
    },
    async completionPage(from: Date, to: Date, after?: CompletionBoundary) {
      if (!(from < to)) throw invalid("Enter a valid completion interval.");
      const { rows } = await client.query<CompletionFact>(
        `SELECT e.id,e.task_id,e.created_at::text,t.deleted_at
         FROM codesync.task_events e JOIN codesync.tasks t ON (t.project_id,t.id)=(e.project_id,e.task_id)
         WHERE e.project_id=$1 AND e.new_status='done' AND e.created_at >= $2 AND e.created_at < $3
           AND ($4::timestamptz IS NULL OR (e.created_at,e.id)>($4,$5::uuid))
         ORDER BY e.created_at,e.id LIMIT 101`,
        [project, from, to, after?.created_at, after?.id],
      );
      const items = rows.slice(0, 100);
      const last = items.at(-1);
      return {
        items,
        next:
          rows.length > 100 && last
            ? { id: last.id, created_at: last.created_at }
            : null,
      };
    },
  };
}

// The reporting adapter runs local reads within one current authorized snapshot.
export function taskFacts(
  pool: Pool,
  projects: Pick<ProjectsService, "checkVisibility">,
) {
  return <T>(
    actor: ProjectActor,
    scope: Scope,
    read: (source: ReturnType<typeof facts>) => Promise<T>,
  ) =>
    taskReadSnapshot(pool, async (client) => {
      await projects.checkVisibility(
        client,
        { workspace_id: scope.workspace_id, id: scope.project_id },
        actor,
      );
      return read(facts(client, scope.project_id));
    });
}
