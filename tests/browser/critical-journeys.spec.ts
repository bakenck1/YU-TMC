import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import QRCode from "qrcode";
import { decodeQrImage } from "../helpers/decode-qr";

const password = requiredEnvironment("BROWSER_SMOKE_PASSWORD");
const adminEmail = requiredEnvironment("BROWSER_SMOKE_ADMIN_EMAIL");
const ownerEmail = requiredEnvironment("BROWSER_SMOKE_OWNER_EMAIL");
const recipientEmail = requiredEnvironment("BROWSER_SMOKE_RECIPIENT_EMAIL");
const inventoryNumber = requiredEnvironment("BROWSER_SMOKE_INVENTORY_NUMBER");

test.describe.serial("critical production journeys", () => {
  // Each journey represents a separate client; shared runner IP must not spend
  // the next journey's production API budget.
  test.beforeEach(async ({ context }, info) => {
    await context.setExtraHTTPHeaders({ "x-real-ip": `192.0.2.${info.parallelIndex + info.line % 200 + 1}` });
  });
  test("item pages hide foreign and IT objects and barcode printing omits private metadata", async ({ page }) => {
    await login(page, ownerEmail);
    await page.goto("/items?tab=maintenance");
    await expect(page).toHaveURL(/status=lifecycle%3Amaintenance/);
    for (const path of ["/items/10000000-0000-4000-8000-000000000011", "/items/10000000-0000-4000-8000-000000000099", "/items/10000000-0000-4000-8000-000000000006/qr?kind=qr"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "404", exact: true })).toBeVisible();
      await expect(page.getByText("Hidden cabinet evidence", { exact: true })).toHaveCount(0);
    }
    const barcode = await page.request.get("/items/10000000-0000-4000-8000-000000000006/qr?kind=barcode");
    expect(barcode.status()).toBe(200);
    const payload = await barcode.text();
    for (const field of ["unitPrice", "servicePhotoUrl", "responsibilityPeriodIdAtRequest"]) expect(payload).not.toContain(field);
    await logout(page);
    await login(page, adminEmail);
    for (const suffix of ["", "/qr?kind=barcode"]) {
      await page.goto("/items/10000000-0000-4000-8000-000000000009" + suffix);
      await expect(page.getByRole("heading", { name: "404", exact: true })).toBeVisible();
      await expect(page.getByText("Private IT camera", { exact: true })).toHaveCount(0);
    }
  });

  test("printed room QR images load under production CSP and encode the actual cabinet links", async ({ page }) => {
    await login(page, "browser-smoke-printer@example.invalid", "/inventory");
    const apiImages: string[] = [];
    page.on("request", request => { if (/\/api\/inventory\/rooms\/[^/]+\/qr/.test(request.url())) apiImages.push(request.url()); });
    await page.goto("/inventory/rooms/qr-print?all=1");
    const images = page.getByRole("img", { name: /^QR / });
    await expect(images).toHaveCount(2);
    for (const image of await images.all()) {
      await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      const encoded = await decodeQrImage((await image.getAttribute("src"))!);
      expect(new URL(encoded).pathname).toMatch(/^\/rooms\/qr\//);
    }
    expect(apiImages).toEqual([]);
    await expect(page.getByRole("button", { name: "Печать QR-кодов", exact: true })).toBeEnabled();
  });
  test("campus map can be scrolled horizontally on a narrow screen", async ({ page }) => {
    await login(page, adminEmail);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const map = page.getByTestId("campus-map-scroll");
    await expect(map).toBeVisible();
    await map.hover();
    await page.mouse.wheel(600, 0);
    await expect.poll(() => map.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  });

  test("room QR links and the mobile scanner open the cabinet", async ({ page }) => {
    const qrPath = "/rooms/qr/YUQ1%3A00000000000000000000000000";
    const booking = "https://qabyldau.yu.edu.kz/?room=browser-smoke-qr-office";
    const bookingLink = page.getByRole("link", { name: "Записаться на приём" });
    await page.setViewportSize({ width: 390, height: 844 });
    const legacyResponse = await page.goto("/rooms/qr/legacy%253Avalue");
    expect(legacyResponse?.status()).toBe(200);
    await expect(bookingLink).toHaveAttribute("href", "https://qabyldau.yu.edu.kz/?room=tmc_10000000-0000-4000-8000-000000000005");
    await page.goto(qrPath);
    await expect(page).toHaveURL(new URL(qrPath, page.url()).href);
    await expect(bookingLink).toHaveAttribute("href", booking);
    await expect(page.getByText("Browser Smoke Laptop", { exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "Войти", exact: true }).click();
    await expect(page).toHaveURL(/\/login\?returnTo=/);
    await page.getByLabel("Email", { exact: true }).fill(adminEmail);
    await page.getByLabel("Пароль", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(page).toHaveURL(new URL(qrPath, page.url()).href);
    await expect(page.getByRole("heading", { name: "E2E-101", exact: true })).toBeVisible();
    await expect(page.getByText("Browser Smoke Laptop", { exact: true })).toBeVisible();
    for (const path of [qrPath, qrPath.replace("%3A", ":")]) {
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { name: "E2E-101", exact: true })).toBeVisible();
      await expect(bookingLink).toHaveAttribute("href", booking);
      await page.reload();
      await expect(page.getByText("Browser Smoke Laptop", { exact: true })).toBeVisible();
    }
    await page.goto("/scan");
    const frame = await QRCode.toDataURL(`https://inventory.yu.edu.kz${qrPath}`, { width: 480, margin: 4 });
    await page.evaluate((imageUrl) => {
      navigator.mediaDevices.getUserMedia = async () => {
        const image = new Image();
        image.src = imageUrl;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const drawing = canvas.getContext("2d")!;
        const draw = () => drawing.drawImage(image, 0, 0);
        draw();
        const stream = canvas.captureStream(0);
        const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
        const timer = window.setInterval(() => { draw(); track.requestFrame(); }, 100);
        const stop = track.stop.bind(track);
        track.stop = () => { window.clearInterval(timer); stop(); };
        return stream;
      };
    }, frame);
    await page.getByRole("button", { name: "Сканировать QR кабинета", exact: true }).click();
    const scanner = page.getByRole("dialog");
    await scanner.getByRole("button", { name: "Открыть камеру", exact: true }).click();
    await expect(page).toHaveURL(/\/rooms\/10000000-0000-4000-8000-000000000005\?/);
    expect(new URL(page.url()).searchParams.get("returnTo")).toBe("/scan");
    await expect(page.getByRole("heading", { name: "E2E-101", exact: true })).toBeVisible();
    await expect(bookingLink).toHaveAttribute("href", booking);

    await page.goto("/rooms/10000000-0000-4000-8000-000000000005?qr=YUQ1%3A00000000000000000000000001");
    await expect(bookingLink).toHaveAttribute("href", booking);
  });

  test("employees can book a published closed cabinet without seeing its inventory", async ({ page }) => {
    const closedQr = "/rooms/qr/YUQ1%3A00000000000000000000000001";
    await page.setViewportSize({ width: 360, height: 640 });
    await login(page, ownerEmail);
    await page.goto("/scan");
    await page.getByRole("button", { name: "Сканировать QR кабинета", exact: true }).click();
    const scanner = page.getByRole("dialog");
    await scanner.getByRole("textbox").fill(new URL(closedQr, page.url()).href);
    await scanner.getByRole("button", { name: "Проверить", exact: true }).click();
    await scanner.getByRole("link", { name: "Онлайн-запись" }).click();
    await expect(page).toHaveURL(new RegExp(`${closedQr}(\\?.*)?$`));
    await expect(page.getByRole("link", { name: "Записаться на приём" })).toHaveAttribute("href", "https://qabyldau.yu.edu.kz/?room=tmc_10000000-0000-4000-8000-000000000010");
    await expect(page.getByText("Hidden cabinet evidence", { exact: true })).toHaveCount(0);
  });

  test("Facilities resolves the exact active legacy QR for Qabyldau", async ({ request }) => {
    const endpoint = "/api/v1/rooms?qr=legacy%253Avalue";
    const headers = { Authorization: "Bearer browser-smoke-facilities-key-for-isolated-tests" };
    expect((await request.get(endpoint)).status()).toBe(401);
    const match = await request.get(endpoint, { headers });
    expect(match.status()).toBe(200);
    const { rooms } = await match.json();
    expect(rooms).toHaveLength(1);
    expect(rooms[0]).toMatchObject({ id: "10000000-0000-4000-8000-000000000005", qrCode: "legacy%3Avalue" });
    const missing = await request.get("/api/v1/rooms?qr=unissued-room-qr", { headers });
    expect(await missing.json()).toEqual({ rooms: [] });
  });

  test("admin applies and removes the project flag from the inventory actions menu", async ({ page }, testInfo) => {
    const evidence = captureSafeEvidence(page);
    try {
      await login(page, adminEmail);
      for (const isProject of [true, false]) {
        await page.goto("/items");
        await page.getByRole("checkbox", { name: "Выбрать Browser Smoke Laptop", exact: true }).check();
        await page.getByRole("button", { name: "Действия", exact: true }).click();
        await page.getByRole("menuitem", { name: "Проектный", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Проектный", exact: true });
        await dialog.getByRole("checkbox", { name: "Проектный", exact: true }).setChecked(isProject);
        const saved = page.waitForResponse(response => response.url().endsWith("/api/inventory/items/bulk-project") && response.request().method() === "PATCH");
        await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
        const response = await saved;
        expect(response.status()).toBe(200);
        expect(await response.json()).toEqual({ updatedItemIds: ["10000000-0000-4000-8000-000000000006"] });
        await expect(dialog).not.toBeVisible();
        await page.reload();
        const row = page.getByRole("row").filter({ hasText: "Browser Smoke Laptop" });
        await expect(row.getByText("Проектный", { exact: true })).toHaveCount(isProject ? 1 : 0);
      }
    } finally {
      await attachSafeEvidence(testInfo, evidence);
    }
  });

  test("login persists across refresh and logout revokes protected access", async ({ page }, testInfo) => {
    const evidence = captureSafeEvidence(page);
    try {
      await login(page, adminEmail);
      await page.goto("/profile");
      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByRole("heading", { name: "Browser Smoke Administrator" })).toBeVisible();
      const inventoryCard = page.getByRole("button", { name: /Всего ТМЦ/ });
      await expect(inventoryCard).toContainText("0 ед.");
      await inventoryCard.click();
      await expect(page.getByText("Ничего не найдено", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Browser Smoke Laptop" })).toHaveCount(0);

      await page.reload();
      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByRole("heading", { name: "Browser Smoke Administrator" })).toBeVisible();

      await logout(page);
      await page.goto("/profile");
      await expect(page).toHaveURL(/\/login(?:\?|$)/);
    } finally {
      await attachSafeEvidence(testInfo, evidence);
    }
  });

  test("owner requests a transfer and the recipient accepts it", async ({ page }, testInfo) => {
    const evidence = captureSafeEvidence(page);
    try {
      await login(page, ownerEmail);
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: /Общая стоимость/ }).click();
      const valueList = page.getByRole("region", { name: "Общая стоимость", exact: true });
      await expect(valueList).toBeVisible();
      await page.screenshot({ path: ".artifacts/profile-mobile-expanded.png" });
      await valueList.getByRole("button", { name: "Закрыть", exact: true }).click();
      await page.getByRole("button", { name: /Всего ТМЦ/ }).click();
      const itemLink = page.getByRole("link", { name: "Browser Smoke Laptop", exact: true });
      await expect(itemLink).toHaveAttribute("href", /returnTo=%2Fprofile$/);
      await itemLink.click();
      await expect(page).toHaveURL(/\/items\/[0-9a-f-]{36}\?returnTo=%2Fprofile$/);
      await page.getByRole("link", { name: "Назад к списку" }).click();
      await expect(page).toHaveURL(/\/profile$/);
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto("/tmc/issue");
      await page.getByRole("button", { name: "Сканировать штрих-код", exact: true }).click();

      const scanner = page.getByRole("dialog", { name: "Сканировать штрих-код" });
      await scanner.getByLabel("Или введите код вручную").fill(inventoryNumber);
      await scanner.getByRole("button", { name: "Добавить" }).click();
      await expect(page.getByText("Browser Smoke Laptop", { exact: true })).toBeVisible();

      const recipientPicker = page.getByRole("combobox", { name: "Новый ответственный" });
      await recipientPicker.fill("Browser Smoke Recipient");
      await page.getByRole("option", { name: /Browser Smoke Recipient/ }).click();
      await page.getByRole("button", { name: "Отправить заявку" }).click();

      const requestLink = page.getByRole("link", { name: "Заявка отправлена. Открыть заявку" });
      await expect(requestLink).toBeVisible();
      const requestPath = await requestLink.getAttribute("href");
      expect(requestPath).toMatch(/^\/tmc\/transfer-requests\/[0-9a-f-]{36}$/);
      for (const path of [requestPath!, "/tmc/history"]) {
        const response = await page.request.get(path);
        expect(response.status()).toBe(200);
        const serialized = await response.text();
        for (const field of ["responsibilityPeriodIdAtRequest", "currentResponsibleIdAtRequest", "unitPrice"]) expect(serialized).not.toContain(field);
      }

      await logout(page);
      await login(page, recipientEmail);
      await page.goto(requestPath!);
      await expect(page.getByRole("heading", { name: "Групповая заявка" })).toBeVisible();
      const decisionPath = `/api/inventory/${requestPath!.slice("/tmc/".length)}/decision`;
      const decisionResponsePromise = page.waitForResponse((response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === decisionPath,
      );
      await page.getByRole("button", { name: "Принять все" }).click();
      const decisionResponse = await decisionResponsePromise;
      expect(decisionResponse.status()).toBe(200);
      const decisionBody = await decisionResponse.json();
      expect(decisionBody.request).toMatchObject({
        status: "accepted",
        summary: { total: 1, pending: 0, accepted: 1 },
      });
      await expect(page.getByRole("status").filter({ hasText: "Принято 1 из 1" })).toBeVisible();
      await expect(page.getByText("Принята", { exact: true })).toBeVisible();
      await page.goto("/profile");
      await page.getByRole("button", { name: /Всего ТМЦ/ }).click();
      const receivedLink = page.getByRole("link", { name: "Browser Smoke Laptop", exact: true });
      await expect(receivedLink).toHaveAttribute("href", /returnTo=%2Fprofile$/);
      await receivedLink.click();
      await expect(page).toHaveURL(/\/(?:items|local-barcodes)\/[0-9a-f-]{36}\?returnTo=%2Fprofile$/);
      await page.getByRole("link", { name: "Назад к списку" }).click();
      await expect(page).toHaveURL(/\/profile$/);
    } finally {
      await attachSafeEvidence(testInfo, evidence);
    }
  });
});

async function login(page: Page, email: string, destination = "/profile") {
  await page.goto("/login?manual=1");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${destination}$`));
}

async function logout(page: Page) {
  await page.getByRole("button", { name: "Выход", exact: true }).click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
}

function captureSafeEvidence(page: Page) {
  const requestIds = new Set<string>();
  const startedAt = Date.now();
  const trace: Array<{ method: string; path: string; status: number; elapsedMs: number; phase: string; error?: string; requestId?: string }> = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (trace.length < 400 && !path.startsWith("/_next/static/")) {
      trace.push({ method: request.method(), path, status: 0, elapsedMs: Date.now() - startedAt, phase: "started" });
    }
  });
  page.on("requestfinished", (request) => {
    const path = new URL(request.url()).pathname;
    if (trace.length < 400 && !path.startsWith("/_next/static/")) {
      trace.push({ method: request.method(), path, status: 0, elapsedMs: Date.now() - startedAt, phase: "finished" });
    }
  });
  page.on("requestfailed", (request) => {
    const path = new URL(request.url()).pathname;
    const error = request.failure()?.errorText;
    if (trace.length < 400 && !path.startsWith("/_next/static/")) {
      trace.push({ method: request.method(), path, status: 0, elapsedMs: Date.now() - startedAt, phase: "failed",
        ...(error && /^net::[A-Z_]+$/.test(error) ? { error } : {}),
      });
    }
  });
  page.on("response", (response) => {
    const requestId = response.headers()["x-request-id"];
    if (requestId && /^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) requestIds.add(requestId);
    if (trace.length < 400 && !new URL(response.url()).pathname.startsWith("/_next/static/")) {
      const url = new URL(response.url());
      trace.push({
        method: response.request().method(),
        path: url.pathname,
        status: response.status(),
        elapsedMs: Date.now() - startedAt,
        phase: "response",
        ...(requestId && /^[a-zA-Z0-9._:-]{1,128}$/.test(requestId) ? { requestId } : {}),
      });
    }
  });
  return { requestIds, trace };
}

async function attachSafeEvidence(
  testInfo: TestInfo,
  evidence: ReturnType<typeof captureSafeEvidence>,
) {
  if (testInfo.status !== testInfo.expectedStatus) {
    await writeFile(testInfo.outputPath("safe-browser-trace.json"), JSON.stringify(evidence.trace, null, 2), { mode: 0o600 });
  }
  await testInfo.attach("request-ids", {
    body: Buffer.from(JSON.stringify([...evidence.requestIds].sort(), null, 2)),
    contentType: "application/json",
  });
  await testInfo.attach("safe-browser-trace", {
    body: Buffer.from(JSON.stringify(evidence.trace, null, 2)),
    contentType: "application/json",
  });
}

function requiredEnvironment(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}
