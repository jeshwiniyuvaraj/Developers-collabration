import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useSession } from "../../app/session";
import {
  Field,
  focusInvalid,
  Notice,
  useSubmission,
} from "../../components/common/form";
import { ApiError } from "../../services/api";
import { logIn } from "./auth-api";
import { emailRule, validPassword } from "./auth-validation";
import artwork from "./login-reference.jpg";
import "./login-page.css";

function PasswordVisibilityIcon({ visible }: { visible: boolean }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {visible ? (
        <>
          <path d="M3 3l18 18M10.5 10.5a2.1 2.1 0 0 0 3 3M6.1 6.1A17.6 17.6 0 0 0 2 12s3.6 6 10 6c1.6 0 3-.4 4.2-1M10 6.2c.6-.1 1.3-.2 2-.2 6.4 0 10 6 10 6a16.1 16.1 0 0 1-2.2 2.8" />
        </>
      ) : (
        <>
          <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      )}
    </svg>
  );
}

export function LoginPage() {
  const { status, signedIn } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const main = useRef<HTMLElement>(null);
  const submission = useSubmission();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const passwordId = useId();
  const [fields, setFields] = useState<{ email?: string; password?: string }>(
    {},
  );
  const [verification, setVerification] = useState<string | null>(null);
  const notice: unknown = location.state?.notice;

  useEffect(() => {
    main.current?.focus();
  }, []);

  if (status.kind === "user") return <Navigate to="/profile" replace />;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: typeof fields = {};
    const mailbox = emailRule.safeParse(email);
    if (!mailbox.success) errors.email = "Enter a valid email address.";
    if (!validPassword(password))
      errors.password = "Enter a password with 12–128 characters.";
    setFields(errors);
    setVerification(null);
    if (!mailbox.success || errors.password) {
      focusInvalid(event.currentTarget, errors);
      return;
    }

    void submission.run(async (signal) => {
      try {
        const user = await logIn({ email: mailbox.data, password }, signal);
        setPassword("");
        signedIn(user);
        navigate("/profile", { replace: true });
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.code === "EMAIL_VERIFICATION_REQUIRED"
        ) {
          setPassword("");
          setPasswordVisible(false);
          setVerification(mailbox.data);
          return;
        }
        throw error;
      }
    });
  }

  return (
    <main className="login-page" ref={main} tabIndex={-1}>
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-art" aria-hidden="true">
          <img src={artwork} alt="" width={752} height={564} />
        </div>
        <div className="login-panel">
          <header className="login-heading">
            <h1 id="login-title">Sign in</h1>
            <Link to="/auth/register">Create an account</Link>
          </header>
          {typeof notice === "string" && <Notice>{notice}</Notice>}
          {verification !== null && (
            <Notice error>
              Verify your email before signing in.{" "}
              <Link to="/auth/resend" state={{ email: verification }}>
                Resend verification
              </Link>
            </Notice>
          )}
          {submission.error && <Notice error>{submission.error}</Notice>}
          <form
            className="login-form form-stack"
            noValidate
            onSubmit={submit}
            aria-busy={submission.pending}
          >
            <Field
              name="email"
              label="Email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              error={fields.email}
            />
            <Field
              id={passwordId}
              name="password"
              label="Password"
              type={passwordVisible ? "text" : "password"}
              autoComplete="current-password"
              spellCheck={false}
              autoCapitalize="none"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              error={fields.password}
              trailingControl={
                <button
                  className="login-password-toggle"
                  type="button"
                  aria-controls={passwordId}
                  aria-label={
                    passwordVisible ? "Hide password" : "Show password"
                  }
                  onClick={() => setPasswordVisible((visible) => !visible)}
                >
                  <PasswordVisibilityIcon visible={passwordVisible} />
                </button>
              }
            />
            <Link className="form-link" to="/auth/forgot">
              Forgot password?
            </Link>
            <button
              className="login-submit"
              type="submit"
              disabled={submission.pending}
            >
              {submission.pending ? "Signing in…" : "Sign in"}
            </button>
            {submission.pending && (
              <span className="sr-only" role="status">
                Signing in
              </span>
            )}
          </form>
        </div>
      </section>
    </main>
  );
}
