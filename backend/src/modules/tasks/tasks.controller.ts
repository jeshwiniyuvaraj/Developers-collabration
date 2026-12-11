import type { Request, Response } from "express";
import { unauthenticated } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { parse, success } from "../../middleware/request.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import type { SprintsService } from "./sprints.service.ts";
import type { TasksService } from "./tasks.service.ts";
import * as schema from "./tasks.schema.ts";

export function tasksController(
  tasks: TasksService,
  sprints: SprintsService,
  session: SessionHttp,
  limits: RateLimits,
) {
  function actor(req: Request, res: Response, kind: "READS" | "WRITES") {
    const current = session.session(req);
    if (!current.principal) throw unauthenticated();
    limits.workspacePrincipal(kind, current.principal.userId, res);
    return {
      principal: current.principal,
      sessionId: current.id,
      requestId: String(res.getHeader("X-Request-Id")),
      budget: (workspace: string) => limits.workspace(kind, workspace, res),
    };
  }
  const id = (req: Request) => parse(schema.item, req.params).id;
  return {
    async listTasks(req: Request, res: Response) {
      success(
        res,
        await tasks.list(
          actor(req, res, "READS"),
          parse(schema.taskList, req.query),
        ),
      );
    },
    async createTask(req: Request, res: Response) {
      const data = await tasks.create(
        actor(req, res, "WRITES"),
        parse(schema.taskCreate, req.body),
      );
      success(res.status(201).location(`/api/v1/tasks/${data.id}`), data);
    },
    async task(req: Request, res: Response) {
      success(res, await tasks.detail(actor(req, res, "READS"), id(req)));
    },
    async patchTask(req: Request, res: Response) {
      success(
        res,
        await tasks.patch(
          actor(req, res, "WRITES"),
          id(req),
          parse(schema.taskPatch, req.body),
        ),
      );
    },
    async deleteTask(req: Request, res: Response) {
      await tasks.delete(
        actor(req, res, "WRITES"),
        id(req),
        parse(schema.taskDelete, req.query).version,
      );
      res.status(204).end();
    },
    async events(req: Request, res: Response) {
      success(
        res,
        await tasks.events(
          actor(req, res, "READS"),
          id(req),
          parse(schema.pageQuery, req.query),
        ),
      );
    },
    async listSprints(req: Request, res: Response) {
      success(
        res,
        await sprints.list(
          actor(req, res, "READS"),
          parse(schema.sprintList, req.query),
        ),
      );
    },
    async createSprint(req: Request, res: Response) {
      const data = await sprints.create(
        actor(req, res, "WRITES"),
        parse(schema.sprintCreate, req.body),
      );
      success(res.status(201).location(`/api/v1/sprints/${data.id}`), data);
    },
    async sprint(req: Request, res: Response) {
      success(res, await sprints.detail(actor(req, res, "READS"), id(req)));
    },
    async patchSprint(req: Request, res: Response) {
      success(
        res,
        await sprints.patch(
          actor(req, res, "WRITES"),
          id(req),
          parse(schema.sprintPatch, req.body),
        ),
      );
    },
    async closeSprint(req: Request, res: Response) {
      success(
        res,
        await sprints.close(
          actor(req, res, "WRITES"),
          id(req),
          parse(schema.sprintClose, req.body).version,
        ),
      );
    },
  };
}
