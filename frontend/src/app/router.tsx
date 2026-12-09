import { Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { Notice } from "../components/common/form";
import {
  EmailLink,
  Forgot,
  Register,
  Resend,
} from "../features/auth/auth-pages";
import { LoginPage } from "../features/auth/login-page";
import {
  EditProfile,
  MyProfile,
  PeerProfile,
} from "../features/profile/profile-pages";
import { Settings } from "../features/profile/settings";
import { PrivateShell, PublicShell } from "../layouts/shells";
import { useSession } from "./session";

function Protected() {
  const { status, refresh } = useSession();
  if (status.kind === "guest") return <Navigate to="/auth" replace />;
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
  if (status.kind === "user") return <PrivateShell key={status.user.id} />;
  return null;
}

function ResendScreen() {
  const location = useLocation();
  const email: unknown = location.state?.email;
  return <Resend email={typeof email === "string" ? email : undefined} />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/profile" replace />} />
      <Route path="/auth" element={<LoginPage />} />
      <Route element={<PublicShell />}>
        <Route path="/auth/register" element={<Register />} />
        <Route path="/auth/forgot" element={<Forgot />} />
        <Route path="/auth/resend" element={<ResendScreen />} />
        <Route
          path="/auth/verify"
          element={<EmailLink key="verify" purpose="verify" />}
        />
        <Route
          path="/auth/reset"
          element={<EmailLink key="reset" purpose="reset" />}
        />
      </Route>
      <Route path="/profile" element={<Protected />}>
        <Route element={<Outlet />}>
          <Route index element={<MyProfile />} />
          <Route path="edit" element={<EditProfile />} />
          <Route path="settings" element={<Settings />} />
          <Route path=":id" element={<PeerProfile />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
