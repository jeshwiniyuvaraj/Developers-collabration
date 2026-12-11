import { lazy, Suspense } from "react";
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
import { ProjectDetailPage } from "../features/projects/project-detail-page";
import { ProjectListPage } from "../features/projects/project-list-page";
import { RepositoryDetailPage } from "../features/repositories/repository-detail";
import { RepositoryListPage } from "../features/repositories/repository-list";
import { TaskDetailPage, TasksPage } from "../features/tasks/task-pages";
import {
  InvitationPage,
  WorkspaceInvitations,
  WorkspaceMembers,
} from "../features/workspaces/membership-pages";
import { TeamList, TeamOverview } from "../features/workspaces/team-pages";
import {
  WorkspaceLayout,
  WorkspaceList,
  WorkspaceOverview,
  WorkspaceSettings,
} from "../features/workspaces/workspace-pages";
import { PrivateShell, PublicShell } from "../layouts/shells";
import { useSession } from "./session";

const ReviewQueuePage = lazy(() =>
  import("../features/reviews/review-queue").then((module) => ({
    default: module.ReviewQueuePage,
  })),
);
const ReviewDetailPage = lazy(() =>
  import("../features/reviews/review-detail").then((module) => ({
    default: module.ReviewDetailPage,
  })),
);
const ChannelsPage = lazy(() =>
  import("../features/channels/channels-page").then((module) => ({
    default: module.ChannelsPage,
  })),
);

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
        <Notice error>
          {status.retryable
            ? "The session service is temporarily unavailable. CodeSync will retry automatically."
            : "CodeSync could not verify your session."}
        </Notice>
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
      <Route path="/workspaces" element={<Protected />}>
        <Route index element={<WorkspaceList />} />
        <Route path=":id" element={<WorkspaceLayout />}>
          <Route index element={<WorkspaceOverview />} />
          <Route path="members" element={<WorkspaceMembers />} />
          <Route path="invitations" element={<WorkspaceInvitations />} />
          <Route path="teams" element={<TeamList />} />
          <Route path="teams/:teamId" element={<TeamOverview />} />
          <Route path="settings" element={<WorkspaceSettings />} />
        </Route>
      </Route>
      <Route path="/projects" element={<Protected />}>
        <Route index element={<ProjectListPage />} />
        <Route path=":id/:section?" element={<ProjectDetailPage />} />
      </Route>
      <Route path="/tasks" element={<Protected />}>
        <Route index element={<TasksPage />} />
        <Route path=":id" element={<TaskDetailPage />} />
      </Route>
      <Route path="/repositories" element={<Protected />}>
        <Route index element={<RepositoryListPage />} />
        <Route path=":id" element={<RepositoryDetailPage />} />
      </Route>
      <Route path="/reviews" element={<Protected />}>
        <Route
          index
          element={
            <Suspense fallback={<p role="status">Loading reviews…</p>}>
              <ReviewQueuePage />
            </Suspense>
          }
        />
        <Route
          path=":id"
          element={
            <Suspense fallback={<p role="status">Loading pull request…</p>}>
              <ReviewDetailPage />
            </Suspense>
          }
        />
      </Route>
      <Route path="/channels" element={<Protected />}>
        <Route
          index
          element={
            <Suspense fallback={<p role="status">Loading conversations…</p>}>
              <ChannelsPage />
            </Suspense>
          }
        />
        <Route
          path=":id"
          element={
            <Suspense fallback={<p role="status">Opening conversation…</p>}>
              <ChannelsPage />
            </Suspense>
          }
        />
      </Route>
      <Route path="/invitations/:id" element={<InvitationPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
