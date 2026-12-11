import { useCallback, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { useSession } from "../../app/session";
import {
  Field,
  focusInvalid,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { useLinkToken } from "../../components/common/use-link-token";
import { ApiError } from "../../services/api";
import { publicSubmit } from "./auth-api";
import {
  emailRule,
  nameRule,
  passwordHelp,
  validPassword,
} from "./auth-validation";
import { captureEmailToken, takeEmailToken } from "./link-token";

type EmailMode = "register" | "forgot" | "resend-verification";
const modeText = {
  register: {
    title: "Create your account",
    intro: "Verify your email to get started with CodeSync.",
    button: "Create account",
  },
  forgot: {
    title: "Forgot password",
    intro: "Request a one-time link to reset your password.",
    button: "Send reset link",
  },
  "resend-verification": {
    title: "Resend verification",
    intro: "Request a fresh email verification link.",
    button: "Send verification link",
  },
};

function EmailForm({
  mode,
  initialEmail = "",
}: {
  mode: EmailMode;
  initialEmail?: string;
}) {
  const submission = useSubmission();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [receipt, setReceipt] = useState("");
  const needsPassword = mode === "register";
  const text = modeText[mode];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = value(data, "email");
    const password = value(data, "password");
    const displayName = value(data, "display_name");
    const errors: Record<string, string> = {};
    if (!emailRule.safeParse(email).success)
      errors.email = "Enter a valid email address.";
    if (needsPassword && !validPassword(password))
      errors.password = "Enter a password with 12–128 characters.";
    if (mode === "register" && !nameRule.safeParse(displayName).success)
      errors.display_name = "Enter a display name with 2–50 characters.";
    setFields(errors);
    if (Object.keys(errors).length) {
      focusInvalid(form, errors);
      return;
    }
    void submission.run(async (signal) => {
      const body: Record<string, string> =
        mode === "register"
          ? { email, password, display_name: displayName }
          : { email };
      const result = await publicSubmit(mode, body, signal);
      form.reset();
      setReceipt(result.message);
    });
  }

  return (
    <>
      <header className="page-heading">
        <h1>{text.title}</h1>
        <p>{text.intro}</p>
      </header>
      {receipt ? (
        <>
          <Notice>
            {receipt} Check your inbox and spam folder. If it doesn’t arrive,
            wait a few minutes and try again.
          </Notice>
          {mode === "register" && (
            <p>
              <Link to="/auth/resend">Request a new verification link</Link>
            </p>
          )}
          {mode !== "register" && (
            <button
              className="secondary"
              type="button"
              onClick={() => setReceipt("")}
            >
              Request another link
            </button>
          )}
        </>
      ) : (
        <>
          {submission.error && <Notice error>{submission.error}</Notice>}
          <form
            className="form-stack"
            noValidate
            onSubmit={submit}
            aria-busy={submission.pending}
          >
            {mode === "register" && (
              <Field
                name="display_name"
                label="Display name"
                autoComplete="name"
                required
                error={fields.display_name}
              />
            )}
            <Field
              name="email"
              label="Email"
              type="email"
              autoComplete="email"
              defaultValue={initialEmail}
              required
              error={fields.email}
            />
            {needsPassword && (
              <Field
                name="password"
                label="Password"
                type="password"
                required
                error={fields.password}
                autoComplete="new-password"
                hint={passwordHelp}
              />
            )}
            <button type="submit" disabled={submission.pending}>
              {submission.pending ? "Submitting…" : text.button}
            </button>
            {submission.pending && (
              <span className="sr-only" role="status">
                Submitting request
              </span>
            )}
          </form>
        </>
      )}
      <div className="auth-footer">
        <Link to="/auth">Back to sign in</Link>
      </div>
    </>
  );
}

export const Register = () => <EmailForm mode="register" />;
export const Forgot = () => <EmailForm mode="forgot" />;
export const Resend = ({ email }: { email?: string }) => (
  <EmailForm mode="resend-verification" initialEmail={email} />
);

export function EmailLink({ purpose }: { purpose: "verify" | "reset" }) {
  const take = useCallback(() => takeEmailToken(purpose), [purpose]);
  const [token, setToken] = useLinkToken(captureEmailToken, take);
  const [receipt, setReceipt] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const submission = useSubmission();
  const reset = purpose === "reset";
  const { securityChanged } = useSession();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    const form = event.currentTarget;
    const body: Record<string, string> = { token };
    if (reset) {
      const data = new FormData(form);
      body.new_password = value(data, "new_password");
      body.confirm_password = value(data, "confirm_password");
      const errors: Record<string, string> = {};
      if (!validPassword(body.new_password))
        errors.new_password = "Enter a password with 12–128 characters.";
      if (body.confirm_password !== body.new_password)
        errors.confirm_password = "Passwords must match.";
      setFields(errors);
      if (Object.keys(errors).length) {
        focusInvalid(form, errors);
        return;
      }
    }
    void submission.run(async (signal) => {
      try {
        const result = await publicSubmit(purpose, body, signal);
        form.reset();
        setReceipt(result.message);
        setToken(undefined);
        if (reset) securityChanged();
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.code === "TOKEN_INVALID_OR_EXPIRED"
        ) {
          form.reset();
          setToken(undefined);
        }
        throw error;
      }
    });
  }
  return (
    <>
      <header className="page-heading">
        <h1>{reset ? "Reset your password" : "Verify your email"}</h1>
        <p>
          {reset
            ? "Choose a new password for your CodeSync account."
            : "Confirm that this email address belongs to you."}
        </p>
      </header>
      {receipt && !token && <Notice>{receipt}</Notice>}
      {submission.error && <Notice error>{submission.error}</Notice>}
      {token && (
        <form
          className="form-stack"
          noValidate
          onSubmit={submit}
          aria-busy={submission.pending}
        >
          {reset && (
            <>
              <Field
                label="New password"
                name="new_password"
                type="password"
                autoComplete="new-password"
                required
                hint={passwordHelp}
                error={fields.new_password}
              />
              <Field
                label="Confirm password"
                name="confirm_password"
                type="password"
                autoComplete="new-password"
                required
                error={fields.confirm_password}
              />
            </>
          )}
          <button type="submit" disabled={submission.pending}>
            {submission.pending
              ? "Submitting…"
              : reset
                ? "Reset password"
                : "Confirm email"}
          </button>
          {submission.pending && (
            <span className="sr-only" role="status">
              Submitting request
            </span>
          )}
        </form>
      )}
      {!receipt && (
        <p>
          {!token && !submission.error && "This link is missing or invalid. "}
          <Link to={reset ? "/auth/forgot" : "/auth/resend"}>
            Request a new link
          </Link>
        </p>
      )}
      <div className="auth-footer">
        <Link to="/auth">Back to sign in</Link>
      </div>
    </>
  );
}
