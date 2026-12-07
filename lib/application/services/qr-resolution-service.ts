
import { isEmployeeRole } from "@/lib/contracts/users";
import type { QrResolutionDto } from "@/lib/contracts/qr-resolution";
import type {
  QrResolutionRecord,
  QrResolutionRepositories,
} from "@/lib/application/ports/qr-resolution-repositories";
import type { UnitOfWork } from "@/lib/application/ports/unit-of-work";
import { ApplicationError } from "@/lib/domain/application-error";
import { parseQrIdentifierInput } from "@/lib/domain/qr-identifier";
import {
  inventoryNumberComparisonKey,
  parseCode39ScanInput,
} from "@/lib/domain/code39";
import {
  hasPermission,
  type AuthorizationActor,
} from "@/lib/security/permissions";

export class QrResolutionService {
  constructor(
    private readonly unitOfWork: UnitOfWork<QrResolutionRepositories>,
  ) {}

  async resolve(
    input: unknown,
    actor: AuthorizationActor,
    kind: "auto" | "barcode" | "qr" = "auto",
    targetScope: "any" | "item" | "room" = "any",
  ): Promise<QrResolutionDto> {
    const fullAccess = hasPermission(actor.role, "inventory.qr.resolve_full");
    const itemAccess = hasPermission(actor.role, "inventory.qr.resolve_item");
    const roomAccess = hasPermission(actor.role, "inventory.qr.resolve_room");
    if (!fullAccess && !itemAccess && !roomAccess) {
      throw new ApplicationError("forbidden", "forbidden");
    }

    if (kind === "barcode") {
      const barcode = parseCode39ScanInput(input);
      if (!barcode.ok) {
        throw new ApplicationError("validation", "invalid_qr");
      }
      const record = await this.unitOfWork.read(({ qr }) =>
        qr.findItemByBarcode(
          barcode.value,
          inventoryNumberComparisonKey(barcode.inventoryNumber),
          barcode.fallbackKey,
          actor.userId,
        ),
      );
      assertItItemAccess(record, actor);
      if (record?.targetKind === "item" && record.itemSection === "it") {
        return {
          status: "unknown",
          canonicalKey: barcode.value,
          format: "legacy_raw",
          qrStatus: null,
          target: null,
        };
      }
      if (
        isClosedForeignItem(record, actor) ||
        !record ||
        !isRecordAccessible(record, {
          fullAccess,
          itemAccess,
          roomAccess,
          targetScope,
          allowInactiveItemScan: targetScope === "item",
        })
      ) {
        return {
          status: "unknown",
          canonicalKey: barcode.value,
          format: "legacy_raw",
          qrStatus: null,
          target: null,
        };
      }
      return toDto(record, fullAccess, actor.userId);
    }

    const parsed = parseQrIdentifierInput(input);
    if (!parsed.ok) {
      throw new ApplicationError(
        "validation",
        parsed.error === "UNSUPPORTED_VERSION"
          ? "unsupported_qr_version"
          : "invalid_qr",
      );
    }

    const resolved = await this.unitOfWork.read(async ({ qr }) => {
      const qrRecord = await qr.findByCanonicalKey(parsed.canonicalKey, actor.userId);
      if (qrRecord || kind === "qr") {
        return { record: qrRecord, fromBarcode: false };
      }
      const barcode = parseCode39ScanInput(parsed.originalValue);
      if (!barcode.ok) return { record: null, fromBarcode: false };
      return {
        record: await qr.findItemByBarcode(
          barcode.value,
          inventoryNumberComparisonKey(barcode.inventoryNumber),
          barcode.fallbackKey,
          actor.userId,
        ),
        fromBarcode: true,
      };
    });
    const { record } = resolved;
    assertItItemAccess(record, actor);
    if (
      record?.targetKind === "room" &&
      record.roomAccessMode === "closed" &&
      isEmployeeRole(actor.role) &&
      !record.currentUserHasRoomItem
    ) {
      return {
        status: "denied",
        canonicalKey: parsed.canonicalKey,
        format: parsed.format,
        qrStatus: record.qrStatus === "active" && record.targetStatus === "active" ? "active" : null,
        target: null,
      };
    }
    if (
      resolved.fromBarcode &&
      record?.targetKind === "item" &&
      record.itemSection === "it"
    ) {
      return {
        status: "unknown",
        canonicalKey: parsed.canonicalKey,
        format: parsed.format,
        qrStatus: null,
        target: null,
      };
    }
    if (
      isClosedForeignItem(record, actor) ||
      !record ||
      !isRecordAccessible(record, {
        fullAccess,
        itemAccess,
        roomAccess,
        targetScope,
        allowInactiveItemScan: false,
      })
    ) {
      return {
        status:
          parsed.format === "generated_v1"
            ? "unissued_system_code"
            : "unknown",
        canonicalKey: parsed.canonicalKey,
        format: parsed.format,
        qrStatus: null,
        target: null,
      };
    }

    return toDto(record, fullAccess, actor.userId);
  }

  async resolveItemBarcodeCandidates(
    input: unknown,
    actor: AuthorizationActor,
  ): Promise<QrResolutionDto[]> {
    const fullAccess = hasPermission(actor.role, "inventory.qr.resolve_full");
    const itemAccess = hasPermission(actor.role, "inventory.qr.resolve_item");
    if (!fullAccess && !itemAccess) {
      throw new ApplicationError("forbidden", "forbidden");
    }

    const barcode = parseCode39ScanInput(input);
    if (!barcode.ok) {
      throw new ApplicationError("validation", "invalid_qr");
    }
    const records = await this.unitOfWork.read(async ({ qr }) => {
      if (qr.findItemsByBarcode) {
        return qr.findItemsByBarcode(
          barcode.value,
          inventoryNumberComparisonKey(barcode.inventoryNumber),
          barcode.fallbackKey,
          actor.userId,
        );
      }
      const record = await qr.findItemByBarcode(
        barcode.value,
        inventoryNumberComparisonKey(barcode.inventoryNumber),
        barcode.fallbackKey,
        actor.userId,
      );
      return record ? [record] : [];
    });

    return records
      .filter((record) =>
        record.itemSection !== "it" &&
        !isClosedForeignItem(record, actor) &&
        isRecordAccessible(record, {
          fullAccess,
          itemAccess,
          roomAccess: false,
          targetScope: "item",
          allowInactiveItemScan: true,
        }),
      )
      .map((record) => toDto(record, fullAccess, actor.userId));
  }

  async resolveItemPhoto(
    input: unknown,
    actor: AuthorizationActor,
    kind: "barcode" | "qr",
  ): Promise<{ bytes: Uint8Array; mimeType: "image/jpeg" }> {
    const resolution = await this.resolve(input, actor, kind, "item");
    const target = resolution.target;
    if (
      resolution.status !== "resolved" ||
      resolution.qrStatus !== "active" ||
      target?.kind !== "item"
    ) {
      throw new ApplicationError("not_found", "item_photo_not_found");
    }

    const photo = await this.unitOfWork.read(({ qr }) =>
      qr.findItemPhoto
        ? qr.findItemPhoto(target.id)
        : Promise.resolve(null),
    );
    if (!photo) {
      throw new ApplicationError("not_found", "item_photo_not_found");
    }
    return photo;
  }
}

function isClosedForeignItem(
  record: QrResolutionRecord | null,
  actor: AuthorizationActor,
): boolean {
  return record?.targetKind === "item" &&
    record.roomAccessMode === "closed" &&
    isEmployeeRole(actor.role) &&
    record.responsibleUserId !== actor.userId;
}

function assertItItemAccess(
  record: QrResolutionRecord | null,
  actor: AuthorizationActor,
) {
  if (
    record?.targetKind === "item" &&
    record.itemSection === "it" &&
    !hasPermission(actor.role, "inventory.it.read")
  ) {
    throw new ApplicationError("forbidden", "forbidden");
  }
}

// A physical barcode grants a bounded read-only item preview, including its
// lifecycle status. Revoked codes and targets outside the requested scope stay
// indistinguishable from absent records.
function isRecordAccessible(
  record: QrResolutionRecord,
  access: {
    fullAccess: boolean;
    itemAccess: boolean;
    roomAccess: boolean;
    targetScope: "any" | "item" | "room";
    allowInactiveItemScan: boolean;
  },
): boolean {
  if (
    access.targetScope !== "any" &&
    record.targetKind !== access.targetScope
  ) {
    return false;
  }
  if (access.fullAccess) return true;
  return !(
    record.qrStatus !== "active" ||
    (record.targetStatus !== "active" && !(
      record.targetKind === "item" &&
      (access.allowInactiveItemScan || record.targetStatus === "decommissioned_in_use")
    )) ||
    !(
      (record.targetKind === "item" && access.itemAccess) ||
      (record.targetKind === "room" &&
        access.targetScope === "room" &&
        access.roomAccess)
    )
  );
}

function toDto(
  record: QrResolutionRecord,
  includeAllResponsibleNames: boolean,
  actorUserId: string,
): QrResolutionDto {
  const isCurrentUserResponsible =
    record.responsibleUserId === actorUserId;
  return {
    status: record.qrStatus === "revoked" ? "revoked" : "resolved",
    canonicalKey: record.canonicalKey,
    format: record.format,
    qrStatus: record.qrStatus,
    target: {
      kind: record.targetKind,
      id: record.targetId,
      status: record.targetStatus,
      title: record.title,
      buildingName: record.buildingName ?? undefined,
      roomDesignation: record.roomDesignation ?? undefined,
      inventoryNumber: record.inventoryNumber ?? undefined,
      responsibleName:
        record.targetKind === "item" ||
        includeAllResponsibleNames ||
        isCurrentUserResponsible
          ? record.responsibleName
          : undefined,
      responsibleId:
        record.targetKind === "item"
          ? record.responsibleUserId ?? null
          : undefined,
      isAssigned:
        typeof record.responsibleUserId === "string" &&
        record.responsibleUserId.length > 0,
      isCurrentUserResponsible,
      itemDetails:
        record.targetKind === "item" &&
        record.itemType &&
        record.itemQuantity !== null &&
        record.itemQuantity !== undefined &&
        record.itemUnitPrice !== null &&
        record.itemUnitPrice !== undefined &&
        record.itemCondition &&
        record.itemConnectionStatus &&
        record.itemCreatedAt
          ? {
              itemType: record.itemType,
              brand: record.itemBrand ?? null,
              model: record.itemModel ?? null,
              description: record.itemDescription ?? null,
              quantity: record.itemQuantity,
              unitPrice: record.itemUnitPrice,
              condition: record.itemCondition,
              connectionStatus: record.itemConnectionStatus,
              photoUrl: record.itemHasPhoto
                ? scannedItemPhotoUrl(record.canonicalKey, record.format)
                : null,
              createdAt: record.itemCreatedAt.toISOString(),
            }
          : undefined,
    },
  };
}

function scannedItemPhotoUrl(canonicalKey: string, format: QrResolutionDto["format"]) {
  const kind = format === "legacy_raw" ? "barcode" : "qr";
  return `/api/inventory/qr/item-photo?value=${encodeURIComponent(canonicalKey)}&kind=${kind}`;
}
