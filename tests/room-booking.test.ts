import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { NextRequest } from "next/server";
import { getRoomBooking } from "../lib/server/room-booking";
import { proxy } from "../proxy";

const home = "https://qabyldau.yu.edu.kz/";
const roomId = "abcdefab-1111-4111-8111-111111111111";

afterEach(() => mock.restoreAll());

test("looks up the published Qabyldau alias by the inventory room ID", async () => {
  const resolveRoom: typeof fetch = async () => Response.json({ id: "published-office", enabled: 1 });
  const fetchMock = mock.method(globalThis, "fetch", resolveRoom);
  const alias = `tmc_${roomId}`;
  assert.deepEqual(await getRoomBooking(roomId.toUpperCase()), { status: "available", href: `${home}?room=${alias}` });

  const [request, options] = fetchMock.mock.calls[0].arguments;
  const url = new URL(String(request));
  assert.equal(url.origin, new URL(home).origin);
  assert.equal(url.pathname, "/api/yu");
  assert.equal(url.searchParams.get("view"), "resolve");
  assert.equal(url.searchParams.get("value"), alias);
  assert.equal(new Headers(options?.headers).has("authorization"), false);
  assert.equal(options?.cache, "no-store");
  assert.equal(options?.redirect, "error");
  assert.ok(options?.signal instanceof AbortSignal);
});

test("keeps the booking directory available when a room cannot be resolved", async () => {
  for (const respond of [
    () => Response.json({ error: "ROOM" }, { status: 404 }),
    () => Response.json({ id: "unpublished-office", enabled: false }),
    () => Response.json({ bookingUrl: "https://another.example/" }),
    () => new Response("not json"),
    () => { throw new DOMException("Timed out", "TimeoutError"); },
  ]) {
    const fetchMock = mock.method(globalThis, "fetch", async () => respond());
    assert.deepEqual(await getRoomBooking(roomId), { status: "available", href: `${home}?view=rooms` });
    fetchMock.mock.restore();
  }
});

test("checks the trusted printed QR before the inventory ID", async () => {
  const requests: { value: string | null; signal: AbortSignal | null | undefined }[] = [];
  const qrCode = "legacy%3Avalue";
  mock.method(globalThis, "fetch", async (request: string, options?: RequestInit) => {
    requests.push({ value: new URL(request).searchParams.get("value"), signal: options?.signal });
    return Response.json({ id: "older-office", enabled: true });
  });
  assert.deepEqual(await getRoomBooking(roomId, qrCode), { status: "available", href: `${home}?room=older-office` });
  assert.deepEqual(requests.map(({ value }) => value), [
    `https://inventory.yu.edu.kz/rooms/qr/${encodeURIComponent(qrCode)}`,
  ]);
});

test("falls back to the inventory ID when the QR lookup misses or is rate limited", async () => {
  for (const status of [404, 429]) {
    const requests: { value: string | null; signal: AbortSignal | null | undefined }[] = [];
    const fetchMock = mock.method(globalThis, "fetch", async (request: string, options?: RequestInit) => {
      requests.push({ value: new URL(request).searchParams.get("value"), signal: options?.signal });
      return requests.length === 1
        ? new Response(null, { status })
        : Response.json({ id: `tmc_${roomId}`, enabled: true });
    });
    assert.deepEqual(await getRoomBooking(roomId, "unlinked"), { status: "available", href: `${home}?room=tmc_${roomId}` });
    assert.deepEqual(requests.map(({ value }) => value), ["https://inventory.yu.edu.kz/rooms/qr/unlinked", `tmc_${roomId}`]);
    assert.equal(requests[0].signal, requests[1].signal);
    fetchMock.mock.restore();
  }
});

test("does not retry by QR when Qabyldau is unavailable", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  assert.deepEqual(await getRoomBooking(roomId, "legacy-office"), { status: "available", href: `${home}?view=rooms` });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("the proxy admits printed QR links for visitors and keeps the internal cabinet route behind login", () => {
  const origin = "https://inventory.yu.edu.kz";
  const response = proxy(new NextRequest(`${origin}/rooms/qr/YUQ1%3A29A5TSDMTBH1K774SJYDMGYY7X`));
  assert.equal(response.headers.get("x-middleware-next"), "1");
  assert.ok(response.headers.has("Content-Security-Policy"));

  const protectedPath = "/rooms/11111111-1111-4111-8111-111111111111";
  const loginUrl = new URL(proxy(new NextRequest(origin + protectedPath)).headers.get("location")!);
  assert.equal(loginUrl.pathname, "/login");
  assert.equal(loginUrl.searchParams.get("returnTo"), protectedPath);
});
