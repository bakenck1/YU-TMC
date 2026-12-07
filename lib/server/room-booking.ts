import "server-only";

import type { RoomBookingDto } from "@/lib/contracts/room-booking";

const BOOKING_HOME = "https://qabyldau.yu.edu.kz/";

export async function getRoomBooking(roomId: string, qrCode?: string | null): Promise<RoomBookingDto> {
  const roomAlias = `tmc_${roomId.toLowerCase()}`;
  const bookingUrl = new URL(BOOKING_HOME);
  const endpoint = new URL("/api/yu", bookingUrl);
  endpoint.searchParams.set("view", "resolve");
  const signal = AbortSignal.timeout(1500);
  const resolve = (value: string) => {
    endpoint.searchParams.set("value", value);
    return fetch(endpoint.href, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal,
    });
  };

  try {
    // Use the same public lookup as the Qabyldau scanner. It only resolves published appointments.
    const printedQr = qrCode && `https://inventory.yu.edu.kz/rooms/qr/${encodeURIComponent(qrCode)}`;
    let response = await resolve(printedQr || roomAlias);
    let useResolvedId = Boolean(printedQr);
    if (printedQr && (response.status === 404 || response.status === 429)) {
      await response.body?.cancel();
      response = await resolve(roomAlias);
      useResolvedId = false;
    }
    if (!response.ok) {
      await response.body?.cancel();
    } else {
      const data: unknown = await response.json();
      if (data && typeof data === "object" && "id" in data &&
          typeof data.id === "string" && /^[a-z0-9_-]{1,160}$/i.test(data.id) &&
          "enabled" in data && (data.enabled === true || data.enabled === 1)) {
        bookingUrl.searchParams.set("room", useResolvedId ? data.id : roomAlias);
      }
    }
  } catch {
    // The public directory still lets visitors choose an office when lookup is down.
  }

  if (!bookingUrl.searchParams.has("room")) bookingUrl.searchParams.set("view", "rooms");
  return { status: "available", href: bookingUrl.href };
}
