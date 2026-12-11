import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useSession } from "../app/session";
import { Avatar } from "../features/profile/profile-pages";
import { AuthFrame } from "./auth-frame";

function Brand() {
  return (
    <Link className="brand" to="/" aria-label="CodeSync home">
      <span className="brand-mark" aria-hidden="true">
        C
      </span>
      CodeSync
    </Link>
  );
}

function RouteMain({ className }: { className: string }) {
  const ref = useRef<HTMLElement>(null);
  const location = useLocation();
  useEffect(() => {
    ref.current?.focus();
  }, [location.pathname]);
  return (
    <main id="main-content" tabIndex={-1} className={className} ref={ref}>
      <Outlet />
    </main>
  );
}

export function PublicShell() {
  return (
    <AuthFrame>
      <Outlet />
    </AuthFrame>
  );
}

const mainLinks = [
  { label: "My profile", to: "/profile", icon: "profile" },
  { label: "Workspaces", to: "/workspaces", icon: "workspace" },
  { label: "Projects", to: "/projects", icon: "project" },
  { label: "Tasks and sprints", to: "/tasks", icon: "task" },
  { label: "Repositories", to: "/repositories", icon: "project" },
  { label: "Reviews", to: "/reviews", icon: "task" },
  { label: "Conversations", to: "/channels", icon: "workspace" },
  { label: "Account settings", to: "/profile/settings", icon: "settings" },
] as const;

export function PrivateShell() {
  const { status } = useSession();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const location = useLocation();
  const toggle = useRef<HTMLButtonElement>(null);
  const firstLink = useRef<HTMLAnchorElement>(null);
  const viewer = status.kind === "user" ? status.user : null;
  const area = location.pathname.startsWith("/workspaces")
    ? "Workspaces"
    : location.pathname.startsWith("/projects")
      ? "Projects"
      : location.pathname.startsWith("/tasks")
        ? "Tasks and sprints"
        : location.pathname.startsWith("/repositories")
          ? "Repositories"
          : location.pathname.startsWith("/reviews")
            ? "Reviews"
            : location.pathname.startsWith("/channels")
              ? "Conversations"
              : "Profile";
  useEffect(() => {
    if (open) firstLink.current?.focus();
  }, [open]);

  function closeMenu(path: string) {
    setOpen(false);
    if (open && path === location.pathname) toggle.current?.focus();
  }

  return (
    <div
      className={
        collapsed ? "private-shell sidebar-collapsed" : "private-shell"
      }
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          toggle.current?.focus();
        }
      }}
    >
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="app-topbar">
        <div className="app-topbar-start">
          <div className="mobile-brand">
            <Brand />
          </div>
          <button
            type="button"
            className="secondary menu-button"
            ref={toggle}
            aria-expanded={open}
            aria-controls="primary-nav"
            onClick={() => setOpen(!open)}
          >
            {open ? "Close menu" : "Menu"}
          </button>
          <button
            type="button"
            className="secondary sidebar-toggle"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            aria-controls="primary-nav"
            onClick={() => setCollapsed(!collapsed)}
          >
            <span className="nav-icon" data-icon="sidebar" aria-hidden="true" />
          </button>
          <span className="app-area">{area}</span>
        </div>
        {viewer && (
          <div className="app-account">
            <div className="app-account-details">
              <strong>{viewer.display_name}</strong>
              <small>{viewer.email}</small>
            </div>
            <Avatar name={viewer.display_name} />
          </div>
        )}
      </header>
      <aside className={open ? "sidebar sidebar-open" : "sidebar"}>
        <div className="desktop-brand">
          <Brand />
        </div>
        <nav id="primary-nav" aria-label="Primary navigation">
          {mainLinks.map(({ label, to, icon }, index) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/profile"}
              ref={index === 0 ? firstLink : undefined}
              title={collapsed ? label : undefined}
              onClick={() => closeMenu(to)}
            >
              <span className="nav-icon" data-icon={icon} aria-hidden="true" />
              <span className="nav-label">{label}</span>
            </NavLink>
          ))}
        </nav>
      </aside>
      <RouteMain className="workspace-content" />
    </div>
  );
}
