import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { AppRoutes } from "./app/router";
import { SessionProvider } from "./app/session";
import { captureEmailToken } from "./features/auth/link-token";
import "./styles/global.css";

captureEmailToken();
const target = document.getElementById("root");
if (!target) throw new Error("Mount element missing.");
createRoot(target).render(
  <BrowserRouter>
    <SessionProvider>
      <AppRoutes />
    </SessionProvider>
  </BrowserRouter>,
);
