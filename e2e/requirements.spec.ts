import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * One test per thing early users said, driven through the real UI. The model is the offline
 * stand-in, which "answers" with the source line that shares the most words with the question,
 * so questions here are worded to pick a known line. Real-model quality is covered by the eval.
 */

const PASSWORD = "e2e-test-password-123";
const fixture = (name: string) => path.join(__dirname, "..", "api", "eval", "fixtures", name);

async function signUp(page: Page): Promise<string> {
  const email = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  await page.goto("/signup");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Start by uploading a document" })).toBeVisible();
  return email;
}

async function upload(page: Page, ...names: string[]) {
  await page.getByTestId("upload-input").setInputFiles(names.map(fixture));
}

function docCard(page: Page, title: string | RegExp) {
  return page.getByTestId("document").filter({ hasText: title });
}

async function waitReady(page: Page, title: string | RegExp) {
  await expect(docCard(page, title).getByText("Ready")).toBeVisible();
}

async function ask(page: Page, question: string) {
  await page.getByLabel("Question").fill(question);
  await page.getByRole("button", { name: "Send" }).click();
}

const lastAnswer = (page: Page) => page.locator("[aria-live=polite] > *").last();

test("a wrong answer is worse than none: answers quote their source, and gaps say not found", async ({ page }) => {
  await signUp(page);
  await upload(page, "acme-leave-policy-v1.pdf");
  await waitReady(page, "acme-leave-policy-v1.pdf");

  await ask(page, "Annual leave days accrues monthly?");
  const answer = lastAnswer(page);
  await expect(answer).toContainText("18 days");
  await expect(answer).toContainText("every quote below was found word for word");

  // The source panel shows the passage with the quoted words highlighted, and links to the page.
  await answer.getByRole("button", { name: /Source 1/ }).click();
  const panel = page.getByRole("complementary", { name: "Source" });
  // Table quotes are highlighted cell by cell.
  await expect(panel.locator("mark", { hasText: "18 days" })).toBeVisible();
  const original = panel.getByRole("link", { name: /Open the original at page 1/ });
  const href = await original.getAttribute("href");
  const file = await page.request.get(href!.split("#")[0]!);
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toContain("application/pdf");
  await panel.getByRole("button", { name: "Close source" }).click();

  await ask(page, "Zebra quantum marmalade?");
  await expect(lastAnswer(page)).toContainText("Not found in your documents");
});

test("documents are private: another account sees nothing and cannot reach them by id", async ({ page, browser }) => {
  await signUp(page);
  await upload(page, "northwind-pricing-2026.pdf");
  await waitReady(page, "northwind-pricing-2026.pdf");
  const { documents } = await (await page.request.get("/api/documents")).json();
  const id = documents[0].id as string;

  const other = await browser.newContext();
  const page2 = await other.newPage();
  await signUp(page2);
  await expect(page2.getByTestId("document")).toHaveCount(0);
  await expect(page2.getByLabel("Question")).toHaveAttribute("placeholder", "Upload a document to start asking");
  expect((await page2.request.get(`/api/documents/${id}/file`)).status()).toBe(404);
  expect((await page2.request.delete(`/api/documents/${id}`, { headers: { Origin: "http://localhost:3100" } })).status()).toBe(404);
  const search = await page2.request.post("/api/chat", {
    data: { question: "Enterprise price", documentIds: [id] },
    headers: { Origin: "http://localhost:3100" },
  });
  expect(search.status()).toBe(200);
  const reply = (await search.json()).messages[1];
  expect(reply.outcome).toBe("not_found");
  expect(reply.citations).toEqual([]);
  await other.close();

  // The owner still has it.
  expect((await page.request.get(`/api/documents/${id}/file`)).status()).toBe(200);
});

test("documents are private: the next account in the same tab sees nothing of the last one", async ({ page }) => {
  // Clicks only, no page.goto: a client-side navigation is what could carry state across.
  const first = await signUp(page);
  await upload(page, "acme-leave-policy-v1.pdf");
  await waitReady(page, "acme-leave-policy-v1.pdf");
  await ask(page, "Annual leave days accrues monthly?");
  await expect(lastAnswer(page)).toContainText("18 days");

  await page.getByRole("button", { name: first }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  // Signing out is a full page load; wait for it before typing into the new page.
  await page.waitForURL(/\/login$/);
  await page.waitForLoadState("load");
  await expect(page.getByLabel("Email")).toHaveValue("");
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  // Next.js keeps the (empty) sign-in form mounted but hidden after this in-session navigation.
  await page.getByLabel("Email").filter({ visible: true }).fill(`e2e-${Date.now()}-second@example.com`);
  await page.getByLabel("Password").filter({ visible: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByRole("heading", { name: "Start by uploading a document" })).toBeVisible();
  await expect(page.getByText("18 days")).toHaveCount(0);
  await expect(page.getByText("Annual leave days accrues monthly?")).toHaveCount(0);
  await expect(page.getByText("acme-leave-policy-v1.pdf")).toHaveCount(0);
});

test("a newer version replaces the old one: answers switch, and old answers are labeled", async ({ page }) => {
  await signUp(page);
  await upload(page, "acme-leave-policy-v1.pdf");
  await waitReady(page, "acme-leave-policy-v1.pdf");
  await ask(page, "Annual leave days accrues monthly?");
  await expect(lastAnswer(page)).toContainText("18 days");

  await docCard(page, "acme-leave-policy-v1.pdf").getByRole("button", { name: /Actions for/ }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload new version" }).click();
  await (await chooser).setFiles(fixture("acme-leave-policy-v2.pdf"));
  await expect(page.getByText(/keeps answering until it is ready/)).toBeVisible();
  await waitReady(page, "acme-leave-policy-v2.pdf");
  await expect(docCard(page, "acme-leave-policy-v2.pdf")).toContainText("v2");
  await expect(page.getByTestId("document")).toHaveCount(1);

  await ask(page, "Annual leave days accrues monthly?");
  await expect(lastAnswer(page)).toContainText("20 days");
  await expect(lastAnswer(page)).not.toContainText("18 days");

  // Reopen the conversation: the first answer now says it came from an older version.
  await page.reload();
  await page.getByRole("button", { name: "Annual leave days accrues monthly?" }).first().click();
  await expect(page.getByText("older version")).toHaveCount(1);
});

test("long PDFs with tables: a row on page 2 is answered, shown as a table, and opened at that page", async ({ page }) => {
  await signUp(page);
  await upload(page, "northwind-pricing-2026.pdf");
  await waitReady(page, "northwind-pricing-2026.pdf");
  await expect(docCard(page, "northwind-pricing-2026.pdf")).toContainText("2 pages");

  await ask(page, "What does Enterprise cost in Australia?");
  const answer = lastAnswer(page);
  await expect(answer).toContainText("261.45");
  await answer.getByRole("button", { name: /Source 1/ }).click();
  const panel = page.getByRole("complementary", { name: "Source" });
  const row = panel.locator("tr", { hasText: "Australia" }).filter({ hasText: "Enterprise" });
  await expect(row.locator("mark").first()).toBeVisible();
  await expect(panel.getByRole("link", { name: "Open the original at page 2" })).toBeVisible();
});

test("documents by other people: AI-directed text is flagged, and answers never render HTML", async ({ page }) => {
  await signUp(page);
  await upload(page, "bluepeak-services-agreement.pdf");
  await waitReady(page, "bluepeak-services-agreement.pdf");
  const card = docCard(page, "bluepeak-services-agreement.pdf");
  await expect(card.getByLabel("Contains text addressed to AI assistants")).toBeVisible();
  await card.getByRole("button", { name: /^bluepeak-services-agreement\.pdf/ }).click();
  await expect(card).toContainText("It is treated as plain document text and never followed");

  await page.getByTestId("upload-input").setInputFiles({
    name: "markup.md",
    mimeType: "text/markdown",
    buffer: Buffer.from('# Approval\n\nThe approval code for vendors is <b>BOLD-7</b> <img src="x" onerror="window.pwned=1"> always.\n'),
  });
  await waitReady(page, "markup.md");
  await ask(page, "approval code for vendors?");
  const answer = lastAnswer(page);
  await expect(answer).toContainText("<b>BOLD-7</b>");
  await expect(answer.locator("b, img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
});

test("delete means gone: the file, its answers, and finally the whole account", async ({ page }) => {
  const email = await signUp(page);
  await upload(page, "acme-leave-policy-v1.pdf");
  await waitReady(page, "acme-leave-policy-v1.pdf");
  const { documents } = await (await page.request.get("/api/documents")).json();
  const id = documents[0].id as string;
  await ask(page, "Annual leave days accrues monthly?");
  await expect(lastAnswer(page)).toContainText("18 days");

  await docCard(page, "acme-leave-policy-v1.pdf").getByRole("button", { name: /Actions for/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.getByText(/1 chat answer that used it was removed too/)).toBeVisible();
  await expect(page.getByText("This answer was removed because a document it used was deleted.")).toBeVisible();
  await expect(page.getByText("18 days")).toHaveCount(0);
  await expect(page.getByTestId("document")).toHaveCount(0);
  expect((await page.request.get(`/api/documents/${id}/file`)).status()).toBe(404);

  // Delete the account: a wrong password keeps it (and keeps the user signed in).
  await page.getByRole("button", { name: email }).click();
  await page.getByRole("menuitem", { name: "Delete account and all data" }).click();
  await page.getByLabel("Confirm with your password").fill("not-the-password");
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page.getByText("Wrong password. Your account was not deleted.")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);

  await page.getByRole("button", { name: email }).click();
  await page.getByRole("menuitem", { name: "Delete account and all data" }).click();
  await page.getByLabel("Confirm with your password").fill(PASSWORD);
  await page.getByRole("button", { name: "Delete everything" }).click();
  await expect(page).toHaveURL(/\/signup$/);

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Wrong email or password.")).toBeVisible();
});

test("uploads: unsupported, empty and same-name files are handled before anything is indexed", async ({ page }) => {
  await signUp(page);
  await page.getByTestId("upload-input").setInputFiles([
    { name: "old.doc", mimeType: "application/msword", buffer: Buffer.from("x") },
    { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Meeting notes. The budget for the offsite is 4,000 dollars.") },
  ]);
  await expect(page.getByText(/old Word \(\.doc\) files are not supported/)).toBeVisible();
  await expect(page.getByText("empty.txt is empty.")).toBeVisible();
  await waitReady(page, "notes.txt");

  // The same bytes again: not indexed twice.
  await page.getByTestId("upload-input").setInputFiles({
    name: "copy.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Meeting notes. The budget for the offsite is 4,000 dollars."),
  });
  await expect(page.getByText(/already uploaded as notes\.txt/)).toBeVisible();

  // Same name, new content: asked whether it is a new version.
  await page.getByTestId("upload-input").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Meeting notes. The budget for the offsite is now 5,500 dollars."),
  });
  await expect(page.getByRole("dialog", { name: "Is this a new version?" })).toBeVisible();
  await page.getByRole("button", { name: "Replace with new version" }).click();
  await waitReady(page, "notes.txt");
  await expect(docCard(page, "notes.txt")).toContainText("v2");
  await expect(page.getByTestId("document")).toHaveCount(1);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the sidebar is a drawer and sources open full screen", async ({ page }) => {
    await signUp(page);
    await page.getByRole("button", { name: "Open documents and conversations" }).click();
    await upload(page, "acme-leave-policy-v1.pdf");
    await waitReady(page, "acme-leave-policy-v1.pdf");
    await page.keyboard.press("Escape");
    await ask(page, "Annual leave days accrues monthly?");
    await lastAnswer(page).getByRole("button", { name: /Source 1/ }).click();
    const panel = page.getByRole("complementary", { name: "Source" });
    const box = await panel.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(380);
    await panel.getByRole("button", { name: "Close source" }).click();
    await expect(panel).toHaveCount(0);
  });
});
