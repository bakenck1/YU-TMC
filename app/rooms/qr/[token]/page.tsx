import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import PublicRoomWorkspaceScreen from "@/components/PublicRoomWorkspaceScreen";
import { ApplicationError } from "@/lib/domain/application-error";
import { SESSION_COOKIE_NAME } from "@/lib/security/session";
import { getApplicationServices } from "@/lib/server/application";
import { getRoomBooking } from "@/lib/server/room-booking";
import {
  authorizationActor,
  resolveCurrentUserToken,
} from "@/lib/server/security/request-user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function PublicRoomQrPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const { token: encodedToken } = await params;
  let token: string;
  try {
    // Next.js passes URL-encoded dynamic segment values to this page.
    // Decode exactly once so the stored identifier and printed URL stay intact.
    token = decodeURIComponent(encodedToken);
  } catch {
    notFound();
  }
  const returnTo = `/rooms/qr/${encodeURIComponent(token)}`;
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const user = sessionToken
    ? await resolveCurrentUserToken(sessionToken).catch(() => null)
    : null;
  const { returnTo: requestedReturnTo } = await searchParams;
  const rooms = getApplicationServices().rooms;
  let result: Awaited<ReturnType<typeof rooms.findByQr>>;
  try {
    result = await rooms.findByQr(token, user ? authorizationActor(user) : undefined);
  } catch (error) {
    if (error instanceof ApplicationError && (
      error.kind === "not_found" ||
      (error.kind === "validation" && error.publicCode === "invalid_qr")
    )) notFound();
    throw error;
  }
  return (
    <PublicRoomWorkspaceScreen
      room={result.room}
      authenticated={Boolean(user)}
      returnTo={returnTo}
      backTo={user && requestedReturnTo === "/scan" ? "/scan" : undefined}
      readOnly={user?.role === "typography"}
      booking={await getRoomBooking(result.roomId, result.qrCode)}
    />
  );
}
