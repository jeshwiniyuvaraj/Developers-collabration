import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";
import artwork from "../features/auth/login-reference.jpg";
import "../features/auth/login-page.css";

export function AuthFrame({
  children,
  titleId,
  variant,
}: {
  children: ReactNode;
  titleId?: string;
  variant?: "sign-in";
}) {
  const content = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    content.current?.focus({ preventScroll: variant === "sign-in" });
  }, [pathname, variant]);

  return (
    <div
      className={
        variant === "sign-in" ? "login-page login-page--sign-in" : "login-page"
      }
    >
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <section className="login-card" aria-labelledby={titleId}>
        <div className="login-art" aria-hidden="true">
          <img src={artwork} alt="" width={752} height={564} />
        </div>
        <main
          id="main-content"
          className="login-panel"
          ref={content}
          tabIndex={-1}
        >
          {children}
        </main>
      </section>
    </div>
  );
}
