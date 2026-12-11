import { useCallback, useState } from "react";
import type { FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { useSession } from "../../app/session";
import {
  Field,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { LoginPage } from "../auth/login-page";
import { useLinkToken } from "../../components/common/use-link-token";
import { captureInviteToken, takeInviteToken } from "./invite-token";
import {
  Confirm,
  dateLabel,
  deliveryMessage,
  PagedItems,
  roleLabel,
  roles,
  SelectField,
  validRole,
} from "./workspace-controls";
import { useWorkspace } from "./workspace-pages";
import { workspaceApi, workspacePath } from "./workspaces-api";
import type { Member, Role } from "./workspaces-api";

function MemberActions({
  member,
  id,
  changed,
}: {
  member: Member;
  id: string;
  changed: (message: string) => void;
}) {
  const [role, setRole] = useState(member.role);
  return (
    <div className="workspace-actions member-actions">
      <SelectField
        label={`Role for ${member.display_name}`}
        value={role}
        onChange={(event) => {
          const selected = event.target.value;
          if (validRole(selected)) setRole(selected);
        }}
      >
        {roles.map((option) => (
          <option key={option} value={option}>
            {roleLabel[option]}
          </option>
        ))}
      </SelectField>
      <Confirm
        label="Change role"
        subject={member.display_name}
        disabled={role === member.role}
        description={`Set this member’s workspace role to ${roleLabel[role]}.`}
        action={async (signal) => {
          await workspaceApi.changeRole(id, member.user_id, role, signal);
          changed("Workspace role updated.");
        }}
      />
      <Confirm
        label="Transfer ownership"
        subject={member.display_name}
        description="This member will become an Owner and your role will change to Admin."
        action={async (signal) => {
          await workspaceApi.transfer(id, member.user_id, signal);
          changed("Workspace ownership transferred.");
        }}
      />
      <Confirm
        label="Remove member"
        subject={member.display_name}
        description="This member will lose access to this workspace and its teams."
        action={async (signal) => {
          await workspaceApi.removeMember(id, member.user_id, signal);
          changed("Workspace member removed.");
        }}
      />
    </div>
  );
}

export function WorkspaceMembers() {
  const { workspace, refresh } = useWorkspace();
  const { status } = useSession();
  const [params, setParams] = useSearchParams();
  const chosen = params.get("role") ?? "";
  const role: Role | undefined = validRole(chosen) ? chosen : undefined;
  const [version, setVersion] = useState(0);
  const [message, setMessage] = useState("");
  const id = workspace.id;
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.members(id, role, cursor, signal),
    [id, role],
  );
  function changed(message: string) {
    setMessage(message);
    setVersion((previous) => previous + 1);
    refresh();
  }
  return (
    <section className="tile">
      <h2>Workspace members</h2>
      <SelectField
        label="Filter by role"
        value={role ?? ""}
        onChange={(event) =>
          setParams(event.target.value ? { role: event.target.value } : {})
        }
      >
        <option value="">All roles</option>
        {roles.map((item) => (
          <option key={item} value={item}>
            {roleLabel[item]}
          </option>
        ))}
      </SelectField>
      {message && <Notice>{message}</Notice>}
      <PagedItems
        key={`${role ?? "all"}-${version}`}
        load={load}
        empty="No members match this view."
        render={(items) => (
          <ul className="workspace-rows">
            {items.map((item) => (
              <li className="workspace-member-row" key={item.user_id}>
                <div className="workspace-row">
                  <div>
                    <strong>{item.display_name}</strong>
                    <small>Joined {dateLabel(item.joined_at)}</small>
                  </div>
                  <span className="chip">{roleLabel[item.role]}</span>
                </div>
                {workspace.role === "owner" &&
                  status.kind === "user" &&
                  status.user.id !== item.user_id && (
                    <MemberActions member={item} id={id} changed={changed} />
                  )}
              </li>
            ))}
          </ul>
        )}
      />
    </section>
  );
}

export function WorkspaceInvitations() {
  const { workspace } = useWorkspace();
  const [version, setVersion] = useState(0);
  const [message, setMessage] = useState("");
  const submission = useSubmission();
  const id = workspace.id;
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.invites(id, cursor, signal),
    [id],
  );

  function changed(message: string) {
    setMessage(message);
    setVersion((previous) => previous + 1);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const role = value(data, "role") === "admin" ? "admin" : "member";
    void submission.run(async (signal) => {
      const result = await workspaceApi.issue(
        id,
        value(data, "email"),
        role,
        signal,
      );
      form.reset();
      changed(deliveryMessage(result.delivery_status));
    });
  }

  if (workspace.role === "member")
    return (
      <Notice error>You do not have permission to manage invitations.</Notice>
    );
  return (
    <div className="workspace-grid">
      <section className="tile">
        <h2>Pending invitations</h2>
        {message && <Notice>{message}</Notice>}
        <PagedItems
          key={version}
          load={load}
          empty="There are no pending invitations."
          render={(items) => (
            <ul className="workspace-rows">
              {items.map((item) => (
                <li className="workspace-member-row" key={item.id}>
                  <div className="workspace-row">
                    <div>
                      <strong>{item.email}</strong>
                      <small>Expires {dateLabel(item.expires_at)}</small>
                    </div>
                    <span className="chip">{roleLabel[item.role]}</span>
                  </div>
                  <div className="workspace-actions">
                    <Confirm
                      label="Resend"
                      subject={item.email}
                      description="Resending replaces the previous invitation link."
                      action={async (signal) => {
                        const result = await workspaceApi.resend(
                          item.id,
                          signal,
                        );
                        changed(deliveryMessage(result.delivery_status));
                      }}
                    />
                    <Confirm
                      label="Revoke"
                      subject={item.email}
                      description="The recipient will no longer be able to use this invitation."
                      action={async (signal) => {
                        await workspaceApi.revoke(item.id, signal);
                        changed("Invitation revoked.");
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        />
      </section>
      <section className="tile">
        <h2>Invite a member</h2>
        <form className="form-stack" onSubmit={submit}>
          {submission.error && <Notice error>{submission.error}</Notice>}
          <Field
            label="Email address"
            name="email"
            type="email"
            required
            maxLength={254}
          />
          <SelectField
            label="Invitation role"
            name="role"
            defaultValue="member"
          >
            <option value="member">Member</option>
            {workspace.role === "owner" && <option value="admin">Admin</option>}
          </SelectField>
          <button type="submit" disabled={submission.pending}>
            {submission.pending ? "Sending…" : "Send invitation"}
          </button>
        </form>
      </section>
    </div>
  );
}

function InviteResponse({ id }: { id: string }) {
  const { status, refresh } = useSession();
  const take = useCallback(() => takeInviteToken(id), [id]);
  const [token, setToken] = useLinkToken(captureInviteToken, take);
  const [declined, setDeclined] = useState(false);
  const submission = useSubmission();
  const navigate = useNavigate();
  const path = `/invitations/${id}`;
  if (status.kind === "loading")
    return (
      <main className="session-gate" role="status">
        Restoring your session…
      </main>
    );
  if (status.kind === "error")
    return (
      <main className="session-gate">
        <Notice error>Could not restore your session.</Notice>
        <button type="button" onClick={refresh}>
          Try again
        </button>
      </main>
    );
  if (status.kind === "guest" && token) return <LoginPage afterSignIn={path} />;

  function respond(action: "accept" | "decline") {
    if (!token) return;
    void submission.run(async (signal) => {
      const result = await workspaceApi.respond(id, action, token, signal);
      setToken(undefined);
      if (result.status === "accepted")
        await navigate(workspacePath(result.workspace.id), { replace: true });
      else setDeclined(true);
    });
  }
  return (
    <main className="invite-page workspace-flow tile">
      <h1>Workspace invitation</h1>
      {submission.error && <Notice error>{submission.error}</Notice>}
      {declined ? (
        <Notice>Invitation declined.</Notice>
      ) : token ? (
        <>
          <p>
            Choose whether to join using the verified email address that
            received the invitation.
          </p>
          <div className="workspace-actions">
            <button
              type="button"
              disabled={submission.pending}
              onClick={() => respond("accept")}
            >
              Accept invitation
            </button>
            <button
              type="button"
              className="secondary"
              disabled={submission.pending}
              onClick={() => respond("decline")}
            >
              Decline invitation
            </button>
          </div>
        </>
      ) : (
        <Notice error>
          Open the original invitation link from your email or ask the sender
          for a new one.
        </Notice>
      )}
      <Link to={status.kind === "user" ? "/workspaces" : "/auth"}>
        {status.kind === "user" ? "Go to workspaces" : "Go to sign in"}
      </Link>
    </main>
  );
}

export function InvitationPage() {
  const { id } = useParams();
  return id ? <InviteResponse key={id} id={id} /> : null;
}
