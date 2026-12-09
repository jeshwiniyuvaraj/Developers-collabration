import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useSession } from "../../app/session";
import {
  Field,
  focusInvalid,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { ApiError } from "../../services/api";
import { changePassword, logOut } from "../auth/auth-api";
import { passwordHelp, validPassword } from "../auth/auth-validation";
import { ownProfile } from "./profile-api";
import { useResource } from "./use-resource";

const fmt = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function PasswordSettings() {
  const submission = useSubmission();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const { signedOut, securityChanged } = useSession();
  const navigate = useNavigate();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const body = {
      current_password: value(data, "current_password"),
      new_password: value(data, "new_password"),
      confirm_password: value(data, "confirm_password"),
    };
    const errors: Record<string, string> = {};
    if (!validPassword(body.current_password))
      errors.current_password = "Enter your current password.";
    if (!validPassword(body.new_password))
      errors.new_password = "Enter a password with 12–128 characters.";
    if (body.confirm_password !== body.new_password)
      errors.confirm_password = "Passwords must match.";
    setFields(errors);
    setNotice("");
    if (Object.keys(errors).length) {
      focusInvalid(form, errors);
      return;
    }
    void submission.run(async (signal) => {
      const result = await changePassword(body, signal);
      form.reset();
      if (result.reauthentication_required) {
        signedOut();
        navigate("/auth", {
          replace: true,
          state: {
            notice: "Password changed. Sign in with your new password.",
          },
        });
      } else {
        setNotice(result.message);
        securityChanged();
      }
    });
  }
  return (
    <section className="tile">
      <h2>Change password</h2>
      <p>Changing your password signs out your other sessions.</p>
      {notice && <Notice>{notice}</Notice>}
      {submission.error && <Notice error>{submission.error}</Notice>}
      <form
        className="form-stack"
        onSubmit={submit}
        noValidate
        aria-busy={submission.pending}
      >
        <Field
          name="current_password"
          label="Current password"
          type="password"
          autoComplete="current-password"
          required
          error={fields.current_password}
        />
        <Field
          name="new_password"
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          hint={passwordHelp}
          error={fields.new_password}
        />
        <Field
          name="confirm_password"
          label="Confirm password"
          type="password"
          autoComplete="new-password"
          required
          error={fields.confirm_password}
        />
        <button type="submit" disabled={submission.pending}>
          {submission.pending ? "Updating…" : "Update password"}
        </button>
        {submission.pending && (
          <span className="sr-only" role="status">
            Updating password
          </span>
        )}
      </form>
    </section>
  );
}

export function Settings() {
  const { status, signedOut } = useSession();
  const { resource, retry } = useResource(ownProfile);
  const submission = useSubmission();
  const navigate = useNavigate();
  if (status.kind !== "user") return null;
  const { user } = status;

  function signOut() {
    void submission.run(async (signal) => {
      try {
        await logOut(signal);
      } catch (error) {
        if (!(
          error instanceof ApiError && error.code === "AUTHENTICATION_REQUIRED"
        ))
          throw error;
      }
      signedOut();
      navigate("/auth", { replace: true });
    });
  }

  return (
    <>
      <header className="page-heading">
        <h1>Account settings</h1>
        <p>Manage your account details and sign-in security.</p>
      </header>
      <div className="settings-grid">
        <div className="settings-stack">
          <section className="tile">
            <h2>Account information</h2>
            <dl className="details">
              <div>
                <dt>Email</dt>
                <dd>{user.email}</dd>
              </div>
              <div>
                <dt>Email status</dt>
                <dd>Verified</dd>
              </div>
              <div>
                <dt>Display name</dt>
                <dd>
                  {resource.state === "ready"
                    ? resource.data.display_name
                    : user.display_name}
                </dd>
              </div>
            </dl>
            {resource.state === "loading" && (
              <p role="status">Refreshing profile…</p>
            )}
            {resource.state === "error" && (
              <p role="status">
                Using the session display name.{" "}
                <button className="secondary" onClick={retry}>
                  Retry profile
                </button>
              </p>
            )}
            <Link to="/profile/edit">Edit profile</Link>
          </section>
          <section className="tile">
            <h2>Current session</h2>
            <dl className="details">
              <div>
                <dt>Signed in</dt>
                <dd>{fmt.format(new Date(user.session.authenticated_at))}</dd>
              </div>
              <div>
                <dt>Idle expiry</dt>
                <dd>{fmt.format(new Date(user.session.idle_expires_at))}</dd>
              </div>
              <div>
                <dt>Absolute expiry</dt>
                <dd>
                  {fmt.format(new Date(user.session.absolute_expires_at))}
                </dd>
              </div>
            </dl>
            {submission.error && <Notice error>{submission.error}</Notice>}
            <button
              className="secondary"
              type="button"
              onClick={signOut}
              disabled={submission.pending}
            >
              {submission.pending ? "Signing out…" : "Sign out"}
            </button>
          </section>
        </div>
        <PasswordSettings />
      </div>
    </>
  );
}
