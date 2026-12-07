import { notFound } from "next/navigation";
import RoomWorkspaceView from "@/components/RoomWorkspaceView";
import { ApplicationError } from "@/lib/domain/application-error";
import { getApplicationServices } from "@/lib/server/application";
import { getRoomBooking } from "@/lib/server/room-booking";
import { requireAuthenticatedPage } from "@/lib/server/security/page-access";
import { authorizationActor } from "@/lib/server/security/request-user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function RoomPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ returnTo?: string | string[]; qr?: string | string[] }>;
}) {
  const { id } = await params;
  const user = await requireAuthenticatedPage();
  const { returnTo: requestedReturnTo, qr } = await searchParams;
  const rooms = getApplicationServices().rooms;
  let result: Awaited<ReturnType<typeof rooms.findByIdWithBooking>>;
  try {
    result = await rooms.findByIdWithBooking(id, authorizationActor(user), typeof qr === "string" ? qr : undefined);
  } catch (error) {
    if (error instanceof ApplicationError && error.kind === "not_found") notFound();
    throw error;
  }
  const backTo = requestedReturnTo === "/scan" ? "/scan" : user.role === "typography" ? "/inventory" : undefined;
  return (
    <RoomWorkspaceView
      room={result.room}
      authenticated
      returnTo={`/rooms/${id}`}
      backTo={backTo}
      readOnly={user.role === "typography"}
      booking={await getRoomBooking(result.roomId, result.qrCode)}
    />
  );
}
