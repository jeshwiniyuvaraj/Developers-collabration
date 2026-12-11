import type { Request, Response } from "express";
import { unauthenticated } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { parse, success } from "../../middleware/request.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import * as schema from "./projects.schema.ts";
import type { ProjectsService } from "./projects.service.ts";

const feedback = {
  name: "Enter a name with 2–100 characters.",
  title: "Enter a title with 2–100 characters.",
  description: "Keep the description within 2,000 characters.",
  deadline: "Enter a valid calendar date.",
  due_date: "Enter a valid calendar date.",
  deadline_from: "Enter a valid calendar date.",
  deadline_to: "Enter a valid deadline range.",
  status: "Choose an available status.",
  role: "Choose an available role.",
  id: "Choose a valid selection.",
  userId: "Choose a valid selection.",
  member_id: "Choose a valid member.",
  workspace_id: "Choose a valid workspace.",
};

export function projectsController(
  service: ProjectsService,
  sessions: SessionHttp,
  limits: RateLimits,
) {
  function actor(req: Request, res: Response, kind: "READS" | "WRITES") {
    const session = sessions.session(req);
    if (!session.principal) throw unauthenticated();
    limits.workspacePrincipal(kind, session.principal.userId, res);
    return {
      principal: session.principal,
      sessionId: session.id,
      requestId: String(res.getHeader("X-Request-Id")),
      budget: (workspace: string) => limits.workspace(kind, workspace, res),
    };
  }
  const id = (req: Request) => parse(schema.scope, req.params, feedback).id;
  const paging = (req: Request) => parse(schema.pageQuery, req.query);

  return {
    async list(req: Request, res: Response) {
      success(
        res,
        await service.list(
          actor(req, res, "READS"),
          parse(schema.list, req.query, feedback),
        ),
      );
    },
    async create(req: Request, res: Response) {
      const data = await service.create(
        actor(req, res, "WRITES"),
        parse(schema.create, req.body, feedback),
      );
      res.status(201).location(`/api/v1/projects/${data.id}`);
      success(res, data);
    },
    async detail(req: Request, res: Response) {
      success(res, await service.detail(actor(req, res, "READS"), id(req)));
    },
    async update(req: Request, res: Response) {
      success(
        res,
        await service.update(
          actor(req, res, "WRITES"),
          id(req),
          parse(schema.update, req.body, feedback),
        ),
      );
    },
    async archive(req: Request, res: Response) {
      success(res, await service.archive(actor(req, res, "WRITES"), id(req)));
    },
    async members(req: Request, res: Response) {
      success(
        res,
        await service.members(actor(req, res, "READS"), id(req), paging(req)),
      );
    },
    async assign(req: Request, res: Response) {
      const caller = actor(req, res, "WRITES");
      const project = id(req);
      const { member_id, role } = parse(schema.assign, req.body, feedback);
      const data = await service.assign(caller, project, member_id, role);
      res.status(201).location(`/api/v1/projects/${project}/members`);
      success(res, data);
    },
    async changeRole(req: Request, res: Response) {
      const caller = actor(req, res, "WRITES");
      const { id, userId } = parse(schema.memberScope, req.params, feedback);
      success(
        res,
        await service.changeRole(
          caller,
          id,
          userId,
          parse(schema.changeRole, req.body, feedback).role,
        ),
      );
    },
    async remove(req: Request, res: Response) {
      const caller = actor(req, res, "WRITES");
      const { id, userId } = parse(schema.memberScope, req.params, feedback);
      await service.remove(caller, id, userId);
      res.status(204).end();
    },
    async milestones(req: Request, res: Response) {
      success(
        res,
        await service.milestones(
          actor(req, res, "READS"),
          id(req),
          paging(req),
        ),
      );
    },
    async createMilestone(req: Request, res: Response) {
      const data = await service.createMilestone(
        actor(req, res, "WRITES"),
        id(req),
        parse(schema.milestoneCreate, req.body, feedback),
      );
      res.status(201).location(`/api/v1/milestones/${data.id}`);
      success(res, data);
    },
    async milestone(req: Request, res: Response) {
      success(res, await service.milestone(actor(req, res, "READS"), id(req)));
    },
    async updateMilestone(req: Request, res: Response) {
      success(
        res,
        await service.updateMilestone(
          actor(req, res, "WRITES"),
          id(req),
          parse(schema.milestoneUpdate, req.body, feedback),
        ),
      );
    },
  };
}
