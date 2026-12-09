import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
import type { Server } from "node:http";
import { fixture } from "../../backend/test/integration/support.ts";

const initial = "browser example passphrase 123";
const changed = "browser changed passphrase 456";
const recovered = "browser recovered passphrase 789";
const email = "browser@example.test";
const origin = "http://127.0.0.1:4175";
let system: Awaited<ReturnType<typeof fixture>>;
let backend: Server;
let frontend: ViteDevServer;

test.beforeAll(async () => {
  system = await fixture(origin);
  backend = system.app.listen(0, "127.0.0.1");
  await once(backend, "listening");
  const address = backend.address();
  if (!address || typeof address === "string")
    throw new Error("No API socket.");
  frontend = await createServer({
    root: fileURLToPath(new URL("../../frontend/", import.meta.url)),
    configFile: false,
    server: {
      host: "127.0.0.1",
      port: 4175,
      strictPort: true,
      proxy: { "/api": `http://127.0.0.1:${address.port}` },
    },
  });
  await frontend.listen();
});

test.afterAll(async () => {
  await frontend?.close();
  if (backend)
    await new Promise<void>((resolve, reject) =>
      backend.close((error) => (error ? reject(error) : resolve())),
    );
  await system?.close();
});

test("account lifecycle and keyboard navigation work across mobile and desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`${origin}/profile/settings`);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  const login = page.getByRole("region", { name: "Sign in" });
  await expect(
    login.getByRole("link", { name: "Forgot password?" }),
  ).toBeVisible();
  await expect(login.getByLabel("Password", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await login.getByRole("button", { name: "Sign in" }).press("Enter");
  await expect(login.getByLabel("Email", { exact: true })).toBeFocused();
  await expect(login.getByText("Enter a valid email address.")).toBeVisible();
  await expect(
    login.getByText("Enter a password with 12–128 characters."),
  ).toBeVisible();
  const passwordInput = login.getByLabel("Password", { exact: true });
  await passwordInput.fill(initial);
  await login.getByRole("button", { name: "Show password" }).click();
  await expect(passwordInput).toHaveAttribute("type", "text");
  await expect(passwordInput).toHaveValue(initial);
  await login.getByRole("button", { name: "Hide password" }).press("Space");
  await expect(passwordInput).toHaveAttribute("type", "password");
  await expect(passwordInput).toHaveValue(initial);
  await expect(
    login.getByRole("button", { name: "Show password" }),
  ).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(360);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect
    .poll(() =>
      login.evaluate(
        (card) => getComputedStyle(card).gridTemplateColumns.split(" ").length,
      ),
    )
    .toBe(2);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole("link", { name: "Create an account" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByLabel("Display name")).toBeFocused();
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await page.getByLabel("Display name").fill("Browser Developer");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(initial);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "verification link" }),
  ).toBeVisible();

  const verification = await system.sink.link(email);
  await page.goto(verification.href);
  await expect(page).toHaveURL(`${origin}/auth/verify`);
  await page.getByRole("button", { name: "Confirm email" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Email verified" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to sign in" }).click();

  async function signIn(password: string) {
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
  }
  // Simulate the anonymous session expiring while the form remains open.
  await page.context().clearCookies({ name: "codesync_session" });
  await signIn(initial);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  const summary = page.getByRole("region", { name: "Profile summary" });
  await expect(
    summary.getByRole("heading", { name: "Browser Developer" }),
  ).toBeVisible();
  await expect(summary.getByRole("heading", { name: "Skills" })).toBeVisible();
  await expect(
    summary.getByRole("link", { name: "Account settings" }),
  ).toHaveAttribute("href", "/profile/settings");
  await expect(
    page.getByRole("heading", { name: "Assigned projects" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Contributions" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Recent activity" }),
  ).toBeVisible();
  await expect(
    page.getByText("Activity is unavailable", { exact: false }),
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(360);
  const layout = page.locator(".my-profile-layout");
  const columns = () =>
    layout.evaluate(
      (element) =>
        getComputedStyle(element).gridTemplateColumns.split(" ").length,
    );
  await expect.poll(columns).toBe(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(columns).toBe(2);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole("link", { name: "Edit profile" }).click();
  await page.getByLabel("Display name").fill("Browser Dev");
  await page
    .getByLabel("Bio", { exact: true })
    .fill("<script>synthetic text</script>\nOpen to collaboration.");
  await page
    .getByLabel("GitHub profile URL")
    .fill("https://github.com/example-user");
  await page.getByLabel("Skills", { exact: true }).fill("TypeScript");
  await page.getByLabel("Skills", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Remove typescript" }).press("Enter");
  await expect(page.getByLabel("Skills", { exact: true })).toBeFocused();
  await page.getByLabel("Skills", { exact: true }).fill("PostgreSQL");
  await page.getByRole("button", { name: "Add skill" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Your profile was saved" }),
  ).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(360);

  const menu = page.getByRole("button", { name: "Menu" });
  await menu.press("Enter");
  await expect(
    page.getByRole("navigation").getByRole("link", { name: "My profile" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.press("Enter");
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Account settings" })
    .press("Enter");
  await expect(
    page.getByRole("heading", { name: "Account settings" }),
  ).toBeVisible();
  await expect(
    page.getByText("Browser Dev", { exact: true }).last(),
  ).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByLabel("Current password").fill(initial);
  await page.getByLabel("New password").fill(changed);
  await page.getByLabel("Confirm password").fill(changed);
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page.getByText("Your password has been changed.")).toBeVisible();

  const secondTab = await page.context().newPage();
  await secondTab.goto(`${origin}/profile`);
  await expect(
    secondTab.getByRole("heading", { name: "Browser Dev" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(
    secondTab.getByRole("heading", { name: "Sign in" }),
  ).toBeVisible();
  await secondTab.close();
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(
    page.getByRole("heading", { name: "Forgot password" }),
  ).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await expect(page.getByLabel("Email")).toHaveValue(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "password reset link" }),
  ).toBeVisible();
  const reset = await system.sink.link(email, 1);
  await page.goto(reset.href);
  await expect(page).toHaveURL(`${origin}/auth/reset`);
  await page.getByLabel("New password").fill(recovered);
  await page.getByLabel("Confirm password").fill(recovered);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Password reset." }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await signIn(changed);
  await expect(page.getByRole("alert")).toContainText(
    "The email or password is incorrect",
  );
  await signIn(recovered);
  await expect(
    page.getByRole("heading", { name: "Browser Dev" }),
  ).toBeVisible();
  await expect(page.getByText("<script>synthetic text</script>")).toBeVisible();
  await expect(page.getByText("postgresql", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "GitHub profile" }),
  ).toHaveAttribute("href", "https://github.com/example-user");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Browser Dev" }),
  ).toBeVisible();
  await page.goto(`${origin}/profile/00000000-0000-4000-8000-000000000000`);
  await expect(
    page.getByRole("heading", { name: "Profile unavailable" }),
  ).toBeVisible();
});

test("link recovery remains accessible without a token", async ({ page }) => {
  await page.goto(`${origin}/auth/verify`);
  await expect(
    page.getByText("This link is missing or invalid."),
  ).toBeVisible();
  await page.getByRole("link", { name: "Request a new link" }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Resend verification" }),
  ).toBeVisible();
  await page.getByLabel("Email").fill("unknown@example.test");
  await page.getByRole("button", { name: "Send verification link" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "If this email can receive" }),
  ).toBeVisible();
});
