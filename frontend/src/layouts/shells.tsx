import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useSession } from "../app/session";
import { Avatar } from "../features/profile/profile-pages";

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
    <div className="auth-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <aside className="auth-brand">
        <Brand />
        <div className="brand-grid" aria-hidden="true">
          <div className="brand-monogram">C</div>
        </div>
      </aside>
      <div className="auth-panel">
        <RouteMain className="auth-content" />
      </div>
    </div>
  );
}

export function PrivateShell() {
  const { status } = useSession();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const toggle = useRef<HTMLButtonElement>(null);
  const firstLink = useRef<HTMLAnchorElement>(null);
  const viewer = status.kind === "user" ? status.user : null;
  useEffect(() => {
    if (open) firstLink.current?.focus();
  }, [open]);

  function closeMenu(path: string) {
    setOpen(false);
    if (open && path === location.pathname) toggle.current?.focus();
  }

  return (
    <div
      className="private-shell"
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
      <header className="mobile-bar">
        <Brand />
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
      </header>
      <aside className={open ? "sidebar sidebar-open" : "sidebar"}>
        <div className="desktop-brand">
          <Brand />
        </div>
        <nav id="primary-nav" aria-label="Primary navigation">
          <NavLink
            to="/profile"
            end
            ref={firstLink}
            onClick={() => closeMenu("/profile")}
          >
            My profile
          </NavLink>
          <NavLink
            to="/profile/settings"
            onClick={() => closeMenu("/profile/settings")}
          >
            Account settings
          </NavLink>
        </nav>
        {viewer && (
          <div className="sidebar-account">
            <Avatar name={viewer.display_name} />
            <div>
              {viewer.display_name}
              <small>{viewer.email}</small>
            </div>
          </div>
        )}
      </aside>
      <RouteMain className="workspace-content" />
    </div>
  );
}
