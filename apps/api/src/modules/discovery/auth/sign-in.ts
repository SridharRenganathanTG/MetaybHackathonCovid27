import type { Locator, Page } from "playwright";
import type { RequestGuard } from "../security/request-guard.js";

/**
 * Sign-in for products behind a login (demo accounts only).
 *
 * The credentials are typed into the page's own login form and submitted once. They are never logged,
 * never written into observations, evidence or errors, and never sent anywhere but the product's own
 * authorised host (the request guard opens a sign-in window for exactly one submission).
 * The form is found structurally (a visible password field and the text field in the same form), never
 * by an LLM: nothing here clicks an element because of similar text, apart from a link whose whole
 * accessible name is "Sign in" / "Log in" when the start page has no login form of its own.
 */
export interface SignInCredentials {
  username: string;
  password: string;
}

export type SignInOutcome =
  | { ok: true; loginUrl: string; landingUrl: string }
  | { ok: false; reason: "no_login_form" | "rejected" };

/** A link or button whose whole name is a sign-in action (a start page that only links to its login form). */
const LOGIN_ENTRY = /^\s*(?:sign|log)[\s-]?in\s*$|^\s*login\s*$/i;
/** A submit control whose name is a sign-in action, when the form has no explicit submit button. */
const SUBMIT_NAME = /^\s*(?:sign|log)[\s-]?in\b|^\s*login\b|^\s*continue\s*$|^\s*submit\s*$/i;

const PASSWORD = 'input[type="password"]';
const TEXT_FIELDS =
  'input:not([type]), input[type="text"], input[type="email"], input[type="tel"]';

async function visiblePassword(page: Page): Promise<Locator | null> {
  const fields = page.locator(PASSWORD);
  const count = Math.min(await fields.count(), 5);
  for (let i = 0; i < count; i++) {
    if (await fields.nth(i).isVisible()) return fields.nth(i);
  }
  return null;
}

async function firstVisible(candidates: Locator[], editable = false): Promise<Locator | null> {
  for (const group of candidates) {
    const count = Math.min(await group.count(), 10);
    for (let i = 0; i < count; i++) {
      const field = group.nth(i);
      if ((await field.isVisible()) && (!editable || (await field.isEditable()))) return field;
    }
  }
  return null;
}

/** The username field: in the password's own form when there is one, preferring fields marked as usernames. */
async function usernameField(page: Page, password: Locator): Promise<Locator | null> {
  const form = password.locator("xpath=ancestor::form[1]");
  const scope = (await form.count()) > 0 ? form : page.locator("body");
  return firstVisible([
    scope.locator('input[autocomplete="username"], input[autocomplete="email"]'),
    scope.locator('input[type="email"]'),
    scope.locator(TEXT_FIELDS)
  ], true);
}

async function submitControl(page: Page, password: Locator): Promise<Locator | null> {
  const form = password.locator("xpath=ancestor::form[1]");
  if ((await form.count()) > 0) {
    const explicit = await firstVisible([form.locator('button[type="submit"], input[type="submit"]'), form.locator("button:not([type])")]);
    if (explicit) return explicit;
  }
  return firstVisible([page.getByRole("button", { name: SUBMIT_NAME })]);
}

async function passwordGone(page: Page, timeoutMs: number): Promise<boolean> {
  try {
    await page.waitForFunction(
      (selector) => ![...document.querySelectorAll<HTMLElement>(selector)].some((el) => el.offsetParent !== null),
      PASSWORD,
      { timeout: timeoutMs, polling: 250 }
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Signs in on the page the session is on (already navigated to the product's start URL).
 * Returns where the login form was and where the product landed afterwards.
 */
export async function signInToProduct(
  page: Page,
  guard: RequestGuard,
  credentials: SignInCredentials,
  timeoutMs: number
): Promise<SignInOutcome> {
  let password = await visiblePassword(page);
  if (!password) {
    // The start page only links to the login form: follow a control named exactly "Sign in" / "Log in".
    const entry = await firstVisible([page.getByRole("link", { name: LOGIN_ENTRY }), page.getByRole("button", { name: LOGIN_ENTRY })]);
    if (!entry) return { ok: false, reason: "no_login_form" };
    await entry.click({ timeout: timeoutMs }).catch(() => undefined);
    await page.locator(PASSWORD).first().waitFor({ state: "visible", timeout: timeoutMs }).catch(() => undefined);
    password = await visiblePassword(page);
    if (!password) return { ok: false, reason: "no_login_form" };
  }
  const loginUrl = page.url();
  const username = await usernameField(page, password);
  if (!username) return { ok: false, reason: "no_login_form" };

  // Errors from these calls are dropped, never rethrown: a driver error message must not carry a typed value.
  try {
    await username.fill(credentials.username, { timeout: timeoutMs });
    await password.fill(credentials.password, { timeout: timeoutMs });
  } catch {
    return { ok: false, reason: "rejected" };
  }

  const submit = await submitControl(page, password);
  guard.setSignInWindow(true);
  try {
    const sent = await (submit ? submit.click({ timeout: timeoutMs }) : password.press("Enter", { timeout: timeoutMs })).then(
      () => true,
      () => false
    );
    if (!sent) return { ok: false, reason: "rejected" };
    // Signed in once the login form has gone (wrong credentials, MFA or a CAPTCHA keep it on screen).
    if (!(await passwordGone(page, timeoutMs))) return { ok: false, reason: "rejected" };
    await page.waitForLoadState("domcontentloaded", { timeout: timeoutMs }).catch(() => undefined);
  } finally {
    guard.setSignInWindow(false);
  }
  return { ok: true, loginUrl, landingUrl: page.url() };
}
