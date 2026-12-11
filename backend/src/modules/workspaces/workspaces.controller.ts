import type { Request, Response } from "express";
import { unauthenticated } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { parse, success } from "../../middleware/request.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import type { InvitationService } from "./invitations.service.ts";
import * as schema from "./workspaces.schema.ts";
import type { Role } from "./workspaces.schema.ts";
import type { WorkspaceService } from "./workspaces.service.ts";

export function workspaceController(
  service: WorkspaceService,
  invites: InvitationService,
  session: SessionHttp,
  limits: RateLimits,
  canCreateProject?: (role: Role) => boolean,
) {
  function viewer(
    req: Request,
    res: Response,
    kind: "READS" | "WRITES" | "TOKEN",
  ) {
    const principal = session.session(req).principal;
    if (!principal) throw unauthenticated();
    limits.workspacePrincipal(kind, principal.userId, res);
    return principal.userId;
  }

  async function budget(
    id: string,
    user: string,
    res: Response,
    kind: "READS" | "WRITES",
  ) {
    if (await service.currentMembership(id, user))
      limits.workspace(kind, id, res);
  }

  return {
    async list(req: Request, res: Response) {
      const user = viewer(req, res, "READS");
      success(
        res,
        await service.list(user, parse(schema.listQuery, req.query)),
      );
    },
    async create(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { name, slug } = parse(schema.workspaceCreate, req.body);
      const result = await service.create(user, name, slug);
      res.status(201).location(`/api/v1/workspaces/${result.id}`);
      success(res, result);
    },
    async details(req: Request, res: Response) {
      const user = viewer(req, res, "READS");
      const { id } = parse(schema.scope, req.params);
      const query = parse(schema.detailQuery, req.query);
      await budget(id, user, res, "READS");
      const data = await service.details(
        user,
        id,
        "include" in query
          ? { limit: query.activity_limit, cursor: query.activity_cursor }
          : undefined,
      );
      success(
        res,
        canCreateProject
          ? { ...data, can_create_project: canCreateProject(data.role) }
          : data,
      );
    },
    async update(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id } = parse(schema.scope, req.params);
      const body = parse(schema.workspaceUpdate, req.body);
      await budget(id, user, res, "WRITES");
      success(res, await service.update(user, id, body));
    },
    async leave(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id } = parse(schema.scope, req.params);
      await budget(id, user, res, "WRITES");
      await service.exit(user, id, user, true);
      res.status(204).end();
    },
    async members(req: Request, res: Response) {
      const user = viewer(req, res, "READS");
      const { id } = parse(schema.scope, req.params);
      const query = parse(schema.memberQuery, req.query);
      await budget(id, user, res, "READS");
      success(res, await service.members(user, id, query));
    },
    async changeMember(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id, userId } = parse(schema.memberScope, req.params);
      const body = parse(schema.memberUpdate, req.body);
      await budget(id, user, res, "WRITES");
      success(res, await service.changeMember(user, id, userId, body));
    },
    async removeMember(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id, userId } = parse(schema.memberScope, req.params);
      await budget(id, user, res, "WRITES");
      await service.exit(user, id, userId, false);
      res.status(204).end();
    },
    async listInvites(req: Request, res: Response) {
      const user = viewer(req, res, "READS");
      const { id } = parse(schema.scope, req.params);
      success(
        res,
        await invites.list(
          user,
          id,
          parse(schema.invitationQuery, req.query),
          (workspace) => limits.workspace("READS", workspace, res),
        ),
      );
    },
    async issue(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id } = parse(schema.scope, req.params);
      const { email, role } = parse(schema.inviteCreate, req.body);
      const result = await invites.issue(
        user,
        id,
        email,
        role,
        (workspace) => limits.workspace("WRITES", workspace, res),
        (workspace, recipient) =>
          limits.invitation(workspace, user, recipient, res),
      );
      success(res.status(201), result);
    },
    manageInvite(action: "resend" | "revoke") {
      return async (req: Request, res: Response) => {
        const user = viewer(req, res, "WRITES");
        const { id } = parse(schema.scope, req.params);
        success(
          res,
          await invites.manage(
            user,
            id,
            action,
            (workspace) => limits.workspace("WRITES", workspace, res),
            (workspace, recipient) =>
              limits.invitation(workspace, user, recipient, res),
          ),
        );
      };
    },
    redeemInvite(action: "accept" | "decline") {
      return async (req: Request, res: Response) => {
        const user = viewer(req, res, "TOKEN");
        const { id } = parse(schema.scope, req.params);
        const { token } = parse(schema.inviteResolve, req.body);
        success(
          res,
          await invites.redeem(user, id, token, action, (workspace) =>
            limits.workspace("WRITES", workspace, res),
          ),
        );
      };
    },
    async teams(req: Request, res: Response) {
      const user = viewer(req, res, "READS");
      const { id } = parse(schema.scope, req.params);
      const query = parse(schema.listQuery, req.query);
      await budget(id, user, res, "READS");
      success(res, await service.teams(user, id, query));
    },
    async createTeam(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id } = parse(schema.scope, req.params);
      const { name, description } = parse(schema.teamCreate, req.body);
      await budget(id, user, res, "WRITES");
      const result = await service.createTeam(
        user,
        id,
        name,
        description ?? null,
      );
      res.status(201).location(`/api/v1/workspaces/${id}/teams/${result.id}`);
      success(res, result);
    },
    async team(req: Request, res: Response) {
      const user = viewer(req, res, "READS");
      const { id, teamId } = parse(schema.teamScope, req.params);
      await budget(id, user, res, "READS");
      success(res, await service.team(user, id, teamId));
    },
    async updateTeam(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id, teamId } = parse(schema.teamScope, req.params);
      const body = parse(schema.teamUpdate, req.body);
      await budget(id, user, res, "WRITES");
      success(res, await service.updateTeam(user, id, teamId, body));
    },
    async deleteTeam(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id, teamId } = parse(schema.teamScope, req.params);
      await budget(id, user, res, "WRITES");
      await service.deleteTeam(user, id, teamId);
      res.status(204).end();
    },
    async teamMembers(req: Request, res: Response) {
      const user = viewer(req, res, "READS");
      const { id, teamId } = parse(schema.teamScope, req.params);
      const query = parse(schema.pageQuery, req.query);
      await budget(id, user, res, "READS");
      success(res, await service.members(user, id, query, teamId));
    },
    async addTeamMember(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id, teamId } = parse(schema.teamScope, req.params);
      const { user_id } = parse(schema.teamAssignment, req.body);
      await budget(id, user, res, "WRITES");
      success(
        res.status(201),
        await service.addTeamMember(user, id, teamId, user_id),
      );
    },
    async removeTeamMember(req: Request, res: Response) {
      const user = viewer(req, res, "WRITES");
      const { id, teamId, userId } = parse(schema.teamMemberScope, req.params);
      await budget(id, user, res, "WRITES");
      await service.removeTeamMember(user, id, teamId, userId);
      res.status(204).end();
    },
  };
}
