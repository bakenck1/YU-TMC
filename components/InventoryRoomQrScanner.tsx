"use client";

import {
  Camera,
  Keyboard,
  LoaderCircle,
  ScanLine,
  SwitchCamera,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import type { QrResolutionDto } from "@/lib/contracts/qr-resolution";
import {
  startBarcodeScanner,
  type BarcodeScannerSession,
} from "@/lib/browser-barcode-scanner";
import { useAppSettings } from "@/components/AppSettingsProvider";
import { translateCampusBuilding, type TranslationKey } from "@/lib/i18n";

interface ScannedRoom {
  id: string;
  qrKey: string;
  designation: string;
  buildingName: string;
}

export default function InventoryRoomQrScanner({
  onClose,
  onRoomResolved,
  hintKey = "scanner.roomHint",
  linkToDeniedRoom = false,
  requireActiveRoom = false,
}: {
  onClose: () => void;
  onRoomResolved: (room: ScannedRoom) => void;
  hintKey?: TranslationKey;
  linkToDeniedRoom?: boolean;
  requireActiveRoom?: boolean;
}) {
  const { language, t } = useAppSettings();
  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerSessionRef = useRef<BarcodeScannerSession | null>(null);
  const cameraRequestRef = useRef(0);
  const [manualValue, setManualValue] = useState("");
  const [cameraState, setCameraState] = useState<
    "idle" | "starting" | "active" | "unsupported" | "denied"
  >("idle");
  const [facingMode, setFacingMode] = useState<"environment" | "user">(
    "environment",
  );
  const [canSwitchCamera, setCanSwitchCamera] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [messageKey, setMessageKey] = useState<TranslationKey | null>(null);
  const [deniedRoomQr, setDeniedRoomQr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void navigator.mediaDevices?.enumerateDevices?.()
      .then((devices) => {
        if (!cancelled) {
          setCanSwitchCamera(
            devices.filter((device) => device.kind === "videoinput").length > 1,
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, []);

  function stopCamera() {
    cameraRequestRef.current += 1;
    scannerSessionRef.current?.stop();
    scannerSessionRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraState("idle");
  }

  async function startCamera(nextFacingMode = facingMode) {
    stopCamera();
    const requestId = ++cameraRequestRef.current;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState("unsupported");
      return;
    }

    setMessageKey(null);
    setDeniedRoomQr(null);
    setCameraState("starting");
    try {
      const video = videoRef.current;
      if (!video || requestId !== cameraRequestRef.current) {
        setCameraState("idle");
        return;
      }
      const session = await startBarcodeScanner({
        video,
        format: "qr_code",
        facingMode: nextFacingMode,
        onDetected(value) {
          if (requestId !== cameraRequestRef.current) return;
          stopCamera();
          void resolveCode(value);
        },
      });
      if (requestId !== cameraRequestRef.current) {
        session.stop();
        return;
      }
      scannerSessionRef.current = session;
      setFacingMode(nextFacingMode);
      setCameraState("active");
    } catch {
      if (requestId === cameraRequestRef.current) {
        stopCamera();
        setCameraState("denied");
      }
    }
  }

  async function switchCamera() {
    await startCamera(facingMode === "environment" ? "user" : "environment");
  }

  async function resolveCode(value: string) {
    if (!value.trim() || resolving) return;
    setResolving(true);
    setMessageKey(null);
    setDeniedRoomQr(null);
    try {
      const response = await fetch(
        `/api/inventory/qr/resolve?value=${encodeURIComponent(value)}&kind=qr&target=room`,
        { credentials: "same-origin", cache: "no-store" },
      );
      const body = (await response.json().catch(() => null)) as
        | { resolution?: QrResolutionDto; error?: string }
        | null;
      const resolution = body?.resolution;
      if (!response.ok || !resolution) {
        setMessageKey("scanner.verifyFailed");
        return;
      }
      if (resolution.status !== "resolved" || !resolution.target) {
        if (linkToDeniedRoom && resolution.status === "denied" && resolution.qrStatus === "active") {
          setDeniedRoomQr(resolution.canonicalKey);
        }
        setMessageKey(resolution.status === "denied" ? "room.accessClosed" : "scanner.invalidCode");
        return;
      }
      if (resolution.target.kind !== "room") {
        setMessageKey(
          resolution.target.kind === "item"
            ? "scanner.itemInsteadRoom"
            : "scanner.buildingInsteadRoom",
        );
        return;
      }
      if (requireActiveRoom && resolution.target.status !== "active") {
        setMessageKey("scanner.invalidCode");
        return;
      }
      onRoomResolved({
        id: resolution.target.id,
        qrKey: resolution.canonicalKey,
        designation: resolution.target.roomDesignation ?? resolution.target.title,
        buildingName: resolution.target.buildingName
          ? translateCampusBuilding(language, resolution.target.buildingName)
          : t("scanner.buildingFallback"),
      });
    } catch {
      setMessageKey("scanner.offline");
    } finally {
      setResolving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/45 p-0 backdrop-blur-sm sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="room-qr-scanner-title">
      <section className="max-h-dvh w-full overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:max-h-[calc(100dvh-2rem)] sm:max-w-lg sm:rounded-3xl sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="room-qr-scanner-title" className="text-lg font-semibold text-zinc-900">{t("scanner.roomTitle")}</h2>
            <p className="mt-1 text-sm text-zinc-500">{t(hintKey)}</p>
          </div>
          <button type="button" onClick={() => { stopCamera(); onClose(); }} aria-label={t("common.close")} className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-100"><X className="h-5 w-5" /></button>
        </div>

        <div className="relative mt-5 aspect-video overflow-hidden rounded-2xl bg-zinc-950">
          <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
          {cameraState !== "active" ? <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-5 text-center text-sm text-zinc-300"><ScanLine className="h-9 w-9" /><span>{t(cameraState === "unsupported" ? "scanner.browserUnsupported" : cameraState === "denied" ? "scanner.cameraDenied" : "scanner.enableCamera")}</span></div> : null}
        </div>

        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => void startCamera()} disabled={cameraState === "starting" || cameraState === "active"} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-white hover:bg-accent-dark disabled:opacity-50">
            {cameraState === "starting" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
            {cameraState === "active" ? t("scanner.cameraActive") : t("camera.open")}
          </button>
          <button type="button" onClick={() => void switchCamera()} disabled={cameraState === "starting"} aria-label={t("scanner.switchCamera")} title={canSwitchCamera ? t("scanner.switchCamera") : t("scanner.tryOtherCamera")} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-black/10 px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50">
            <SwitchCamera className="h-4 w-4" />
            {facingMode === "environment" ? t("scanner.rear") : t("scanner.front")}
          </button>
        </div>

        <div className="mt-5 border-t border-zinc-100 pt-5">
          <label className="block text-sm font-medium text-zinc-700">{t("scanner.roomManual")}</label>
          <div className="mt-2 flex gap-2">
            <input value={manualValue} onChange={(event) => setManualValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void resolveCode(manualValue); }} placeholder="YUQ1:..." className="min-w-0 flex-1 rounded-xl border border-zinc-200 px-3 py-2.5 text-sm outline-none focus:border-emerald-500" />
            <button type="button" onClick={() => void resolveCode(manualValue)} disabled={resolving || !manualValue.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-zinc-200 px-3 text-sm font-semibold text-zinc-700 disabled:opacity-50"><Keyboard className="h-4 w-4" />{t("scanner.verify")}</button>
          </div>
        </div>
        {messageKey ? <p role="alert" className="mt-4 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800">{t(messageKey)}</p> : null}
        {deniedRoomQr ? (
          <Link href={`/rooms/qr/${encodeURIComponent(deniedRoomQr)}?returnTo=%2Fscan`} className="mt-3 inline-flex min-h-11 items-center rounded-xl border border-zinc-200 px-4 font-semibold text-[#002060]">
            {t("room.bookingTitle")}
          </Link>
        ) : null}
      </section>
    </div>
  );
}
