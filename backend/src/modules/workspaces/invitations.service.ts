import { timingSafeEqual } from "node:crypto";
import type { Config } from "../../config/env.ts";
import type { Delivery } from "../../integrations/mail/delivery.ts";
import { opaqueSecret, tokenDigest } from "../auth/auth.crypto.ts";
import type { Invitation } from "./invitations.repository.ts";
import type { Pagination, WorkspaceCursors } from "./workspaces.cursor.ts";
import {
  allow,
  canInvite,
  conflict,
  denied,
  missing,
  present,
} from "./workspaces.policy.ts";
import type { InviteRole } from "./workspaces.schema.ts";
import type { WorkspaceService } from "./workspaces.service.ts";
import type { WorkspaceStore } from "./workspaces.store.ts";

type Quota = (workspace: string, email: string) => void;
type Budget = (workspace: string) => void;
type Options = Pick<
  Config,
  | "WORKSPACE_INVITATION_TTL_SECONDS"
  | "WORKSPACE_INVITATION_RETENTION_DAYS"
  | "WORKSPACE_ACTIVITY_RETENTION_DAYS"
>;
const pending = () =>
  conflict(
    "INVITATION_PENDING",
    "An invitation is already pending. Use its resend action.",
  );
const alreadyMember = () =>
  conflict("ALREADY_MEMBER", "This account already belongs to the workspace.");
const closed = () =>
  conflict(
    "INVITATION_CLOSED",
    "This invitation is unavailable. Ask a workspace manager for a new invitation.",
  );
const digest = (token: string) =>
  tokenDigest(`workspace-invitation-v1:${token}`);

export class InvitationService {
  private readonly store: WorkspaceStore;
  private readonly cursors: WorkspaceCursors;
  private readonly options: Options;
  private readonly delivery: Pick<Delivery, "invitation">;
  private readonly membership: Pick<WorkspaceService, "publish">;

  constructor(
    store: WorkspaceStore,
    cursors: WorkspaceCursors,
    options: Options,
    delivery: Pick<Delivery, "invitation">,
    membership: Pick<WorkspaceService, "publish">,
  ) {
    this.store = store;
    this.cursors = cursors;
    this.options = options;
    this.delivery = delivery;
    this.membership = membership;
  }

  cleanup() {
    return this.store.invitations.cleanup(
      this.options.WORKSPACE_INVITATION_RETENTION_DAYS,
      this.options.WORKSPACE_ACTIVITY_RETENTION_DAYS,
    );
  }

  list(
    user: string,
    workspace: string,
    input: Pagination & { role?: InviteRole | undefined },
    budget: Budget,
  ) {
    return this.store.read(async (repo, invitations) => {
      const viewer = present(await repo.details(workspace, user));
      allow(viewer.role, "manager");
      if (input.role && !canInvite(viewer.role, input.role)) throw denied();
      budget(workspace);
      const role = viewer.role === "admin" ? "member" : (input.role ?? null);
      return this.cursors.page(
        ["invitations", user, workspace, role ?? "", viewer.role],
        input,
        (after, limit) => invitations.list(workspace, role, after, limit),
      );
    });
  }

  private async deliver(invitation: Invitation, token: string, hash: Buffer) {
    const delivery_status = await this.delivery.invitation(
      invitation.id,
      invitation.email,
      token,
      () =>
        this.store.invitations.current(
          invitation.workspace_id,
          invitation.id,
          hash,
        ),
    );
    return { invitation, delivery_status };
  }

  async issue(
    user: string,
    workspace: string,
    email: string,
    role: InviteRole,
    budget: Budget,
    quota: Quota,
  ) {
    const token = opaqueSecret();
    const hash = digest(token);
    const invitation = await this.store.write(async (repo, invitations) => {
      if (!canInvite(present(await repo.details(workspace, user)).role, role))
        throw denied();
      if (!(await repo.lock(workspace))) throw missing();
      if (!canInvite(present(await repo.details(workspace, user)).role, role))
        throw denied();
      budget(workspace);
      if (await invitations.memberExists(workspace, email))
        throw alreadyMember();
      await invitations.expireRecipient(workspace, email);
      if (await invitations.hasPending(workspace, email)) throw pending();
      quota(workspace, email);
      const row = await invitations.create(
        workspace,
        email,
        role,
        user,
        hash,
        this.options.WORKSPACE_INVITATION_TTL_SECONDS,
      );
      if (!row) throw pending();
      await repo.record(workspace, user, "invitation_issued", row.id);
      return row;
    });
    return this.deliver(invitation, token, hash);
  }

  async manage(
    user: string,
    id: string,
    action: "resend" | "revoke",
    budget: Budget,
    quota: Quota,
  ) {
    const token = opaqueSecret();
    const hash = digest(token);
    const invitation = await this.store.write(async (repo, invitations) => {
      const workspace = present(
        await invitations.resolveWorkspace(id, user, null),
      );
      if (!(await repo.lock(workspace))) throw missing();
      const viewer = present(await repo.details(workspace, user));
      const row = present(await invitations.lock(workspace, id));
      if (!canInvite(viewer.role, row.role)) throw missing();
      budget(workspace);
      if (row.status !== "pending" || !row.live) throw closed();
      if (action === "revoke") {
        const updated = await invitations.close(workspace, id, "revoked");
        await repo.record(workspace, user, "invitation_revoked", id);
        return updated;
      }
      if (await invitations.memberExists(workspace, row.email))
        throw alreadyMember();
      quota(workspace, row.email);
      const updated = await invitations.reissue(
        workspace,
        id,
        user,
        hash,
        this.options.WORKSPACE_INVITATION_TTL_SECONDS,
      );
      await repo.record(workspace, user, "invitation_reissued", id);
      return updated;
    });
    return action === "resend"
      ? this.deliver(invitation, token, hash)
      : invitation;
  }

  async redeem(
    user: string,
    id: string,
    token: string,
    action: "accept" | "decline",
    budget: Budget,
  ) {
    const hash = digest(token);
    const result = await this.store.write(async (repo, invitations) => {
      const email = present(await invitations.verifiedEmail(user));
      const workspace = present(
        await invitations.resolveWorkspace(id, user, email),
      );
      if (!(await repo.lock(workspace))) throw missing();
      const row = present(await invitations.lock(workspace, id));
      if (
        !timingSafeEqual(hash, row.token_hash) ||
        row.email !== (await invitations.verifiedEmail(user))
      )
        throw missing();
      budget(workspace);
      if (row.status !== "pending" || !row.live) throw closed();
      if (action === "decline") {
        await invitations.close(workspace, id, "declined");
        await repo.record(workspace, user, "invitation_declined", id);
        return { status: "declined" as const };
      }
      const issuer = await repo.details(workspace, row.invited_by);
      if (!issuer || !canInvite(issuer.role, row.role)) throw closed();
      if (await repo.member(workspace, user)) throw alreadyMember();
      await repo.addMember(workspace, user, row.role);
      await invitations.close(workspace, id, "accepted");
      await repo.record(workspace, user, "invitation_accepted", id);
      return {
        status: "accepted" as const,
        workspace: present(await repo.details(workspace, user)),
      };
    });
    if (result.status === "accepted")
      this.membership.publish(result.workspace.id, user, "joined");
    return result;
  }
}
