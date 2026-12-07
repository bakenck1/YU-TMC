import "server-only";

import type { RoomBookingDto } from "@/lib/contracts/room-booking";

const BOOKING_HOME = "https://qabyldau.yu.edu.kz/";

export async function getRoomBooking(roomId: string, qrCode?: string | null): Promise<RoomBookingDto> {
  const roomAlias = `tmc_${roomId.toLowerCase()}`;
  const bookingUrl = new URL(BOOKING_HOME);
  const endpoint = new URL("/api/yu", bookingUrl);
  const printedQr = qrCode && `https://inventory.yu.edu.kz/rooms/qr/${encodeURIComponent(qrCode)}`;
  endpoint.searchParams.set("view", "resolve");
  endpoint.searchParams.set("value", printedQr || roomAlias);

  try {
    // Use the same lookup as the Qabyldau scanner so a sticker cannot select a different office.
    const response = await fetch(endpoint.href, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) {
      await response.body?.cancel();
    } else {
      const data: unknown = await response.json();
      if (data && typeof data === "object" && "id" in data &&
          typeof data.id === "string" && /^[a-z0-9_-]{1,160}$/i.test(data.id) &&
          "enabled" in data && (data.enabled === true || data.enabled === 1)) {
        bookingUrl.searchParams.set("room", printedQr ? data.id : roomAlias);
      }
    }
  } catch {
    // The public directory still lets visitors choose an office when lookup is down.
  }

  if (!bookingUrl.searchParams.has("room")) bookingUrl.searchParams.set("view", "rooms");
  return { status: "available", href: bookingUrl.href };
}
