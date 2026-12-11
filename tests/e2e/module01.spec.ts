import { expect, test } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const initial = "browser example passphrase 123";
const changed = "browser changed passphrase 456";
const recovered = "browser recovered passphrase 789";
const email = "browser@example.test";
const origin = "http://127.0.0.1:4175";
let system: Awaited<ReturnType<typeof browserFixture>>;

test.beforeAll(async () => {
  system = await browserFixture(4175);
});

test.afterAll(async () => {
  await system?.close();
});

test("a protected page restores an existing session after the API recovers", async ({
  page,
}) => {
  const address = "session-recovery@browser.example.test";
  await seedVerifiedAccount(
    system.db,
    "Session Recovery",
    address,
    await new PasswordWork(1).hash(initial),
  );
  await page.goto(origin + "/auth");
  await page.getByLabel("Email", { exact: true }).fill(address);
  await page.getByLabel("Password", { exact: true }).fill(initial);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();

  let failures = 1;
  let unavailable = false;
  await page.route("**/api/v1/auth/me", async (route) => {
    if (!unavailable && failures <= 0) return route.continue();
    failures--;
    await route.fulfill({
      status: 503,
      json: {
        success: false,
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Service is temporarily unavailable.",
        },
      },
    });
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  expect(failures).toBe(0);

  unavailable = true;
  await page.reload();
  await expect(
    page.getByText(
      "The session service is temporarily unavailable. CodeSync will retry automatically.",
    ),
  ).toBeVisible({ timeout: 10000 });
  unavailable = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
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
  await page.goto(`${origin}/auth/verify`);
  await expect(
    page.getByText("This link is missing or invalid.", { exact: false }),
  ).toBeVisible();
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
  const profileSaved = Promise.withResolvers<void>();
  const profileRequest = "**/api/v1/profile/me";
  await page.route(profileRequest, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const response = await route.fetch();
    await profileSaved.promise;
    await route.fulfill({ response });
  });
  try {
    await page.getByRole("button", { name: "Save changes" }).press("Enter");
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect(page.getByLabel("Display name")).not.toBeEditable();
    await expect(page.getByLabel("Bio", { exact: true })).not.toBeEditable();
    await expect(page.getByLabel("Avatar URL")).not.toBeEditable();
    await expect(page.getByLabel("GitHub profile URL")).not.toBeEditable();
    await expect(page.getByLabel("Skills", { exact: true })).not.toBeEditable();
    await expect(
      page.getByRole("button", { name: "Add skill" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Remove postgresql" }),
    ).toBeDisabled();
  } finally {
    profileSaved.resolve();
  }
  await expect(
    page.getByRole("status").filter({ hasText: "Your profile was saved" }),
  ).toBeFocused();
  await expect(page.getByLabel("Display name")).toBeEditable();
  await page.unroute(profileRequest);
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

test("public forms recover when the anonymous CSRF session expires", async ({
  page,
  context,
}) => {
  const email = "expired-context@example.test";
  const bootstrap = page.waitForResponse((response) =>
    response.url().endsWith("/api/v1/auth/me"),
  );
  await page.goto(`${origin}/auth/register`);
  await bootstrap;
  await expect
    .poll(async () =>
      (await context.cookies()).some(
        (cookie) => cookie.name === "codesync_session",
      ),
    )
    .toBe(true);
  await context.clearCookies({ name: "codesync_session" });
  await page.getByLabel("Display name").fill("Expired Context");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(initial);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("status")).toContainText("Check your inbox");
  expect((await system.sink.link(email)).pathname).toBe("/auth/verify");
  const records = await system.db.admin.query(
    "SELECT count(*)::int AS count FROM codesync.users WHERE email = $1",
    [email],
  );
  expect(records.rows[0]?.count).toBe(1);
});

test("resetting another account keeps the current browser account signed in", async ({
  page,
}) => {
  const caller = "reset-caller@example.test";
  const recipient = "reset-recipient@example.test";
  const hash = await new PasswordWork(1).hash(initial);
  await seedVerifiedAccount(system.db, "Reset Caller", caller, hash);
  await seedVerifiedAccount(system.db, "Reset Recipient", recipient, hash);
  await page.goto(`${origin}/auth/forgot`);
  await page.getByLabel("Email", { exact: true }).fill(recipient);
  await page.getByRole("button", { name: "Send reset link" }).click();
  const link = await system.sink.link(recipient);
  await page.goto(`${origin}/auth`);
  await page.getByLabel("Email", { exact: true }).fill(caller);
  await page.getByLabel("Password", { exact: true }).fill(initial);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await page.goto(link.href);
  await page.getByLabel("New password", { exact: true }).fill(recovered);
  await page.getByLabel("Confirm password", { exact: true }).fill(recovered);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Password reset. Sign in with your new password.",
  );
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await expect(page.getByText(caller, { exact: true })).toBeVisible();
});
