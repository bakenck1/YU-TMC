import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import type { AppSettings } from "@/lib/app-settings";

import {
  AUDIT_SUBJECT_KINDS,
  DECISION_RECIPIENT_KINDS,
  DECISION_RESOLUTIONS,
  DECISION_STATUSES,
  INSPECTION_STATUSES,
  IDEMPOTENCY_STATES,
  ITEM_CONDITIONS,
  INVENTORY_NUMBER_KINDS,
  ITEM_RESULT_VALUES,
  ITEM_STATUSES,
  CONNECTION_STATUSES,
  NOTIFICATION_AUDIENCE_KINDS,
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_MAILBOX_KINDS,
  NOTIFICATION_SUBJECT_KINDS,
  PHOTO_PURPOSES,
  PHOTO_STATUSES,
  QR_FORMATS,
  QR_ROLES,
  QR_STATUSES,
  QR_TARGET_KINDS,
  RECORD_STATUSES,
  RESPONSIBILITY_SOURCES,
  SERVICE_REQUEST_STATUSES,
  SERVICE_REQUEST_TYPES,
  TMC_TRANSFER_ITEM_RESULTS,
  TMC_TRANSFER_REQUEST_STATUSES,
  TRANSFER_OVERRIDE_OUTCOMES,
  TRANSFER_STATUSES,
} from "@/lib/contracts/inventory-domain";
import { USER_ROLES } from "@/lib/contracts/users";
import { INVENTORY_SECTIONS, IT_EQUIPMENT_TYPES } from "@/lib/it-inventory";
import { PASSPORT_STATUSES, PASSPORT_REJECTION_REASONS } from "@/lib/contracts/room-passports";

/**
 * All application tables are schema-qualified so PostgreSQL's public schema is
 * never an implicit source of application objects. Drizzle does not record an
 * empty pgSchema in its snapshot or generate CREATE SCHEMA for its first table;
 * the committed bootstrap migration deliberately creates this namespace.
 */
export const inventorySchema = pgSchema("yu_inventory");

export const mcpCredentials = inventorySchema.table("mcp_credentials", {
  digest: text().primaryKey(),
  kind: text().notNull(),
  binding: jsonb().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
}, (table) => [
  check("mcp_credentials_kind", sql`${table.kind} in ('consent', 'code', 'access', 'refresh')`),
  index("mcp_credentials_expiry_idx").on(table.expiresAt),
]);

export const oneCLibraryFundNamesTable = inventorySchema.table("one_c_library_fund_names", {
  nameHash: varchar({ length: 64 }).primaryKey(),
  sourceSha256: varchar({ length: 64 }).notNull(),
});

export const oneCLibraryFundAssetsTable = inventorySchema.table("one_c_library_fund_assets", {
  externalId: varchar({ length: 36 }).primaryKey(),
  sourceSha256: varchar({ length: 64 }).notNull(),
});

const transactionId = customType<{ data: string; driverData: string }>({
  dataType: () => "xid8",
});
export const integrationEventsTable = inventorySchema.table("integration_events", {
  id: bigint({ mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  transactionId: transactionId().notNull().default(sql`pg_current_xact_id()`),
  entity: varchar({ length: 40 }).notNull(),
  operation: varchar({ length: 8 }).notNull(),
  recordId: uuid().notNull(),
  payload: jsonb(),
  occurredAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
}, (table) => [
  index("integration_events_transaction_cursor_idx").on(table.transactionId, table.id),
  index("integration_events_record_revision_idx").on(table.entity, table.recordId, table.id),
  check("integration_events_operation_check", sql`${table.operation} in ('upsert', 'delete')`),
  check("integration_events_payload_check", sql`(${table.operation} = 'delete' and ${table.payload} is null) or (${table.operation} = 'upsert' and ${table.payload} is not null)`),
]);

export const oneCMaterialImportBatchesTable = inventorySchema.table("one_c_material_import_batches", {
  id: uuid().primaryKey(),
  requestId: uuid().notNull(),
  sourceFilename: text(),
  sourceSha256: varchar({ length: 64 }).notNull().unique(),
  sourceSnapshotAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
  receivedCount: integer().notNull(),
  createdCount: integer().notNull(),
  updatedCount: integer().notNull(),
  unchangedCount: integer().notNull(),
  receivedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
}, table => [
  check("one_c_material_batches_hash_check", sql`${table.sourceSha256} ~ '^[0-9a-f]{64}$'`),
  check("one_c_material_batches_counts_check", sql`${table.receivedCount} >= 0 AND ${table.createdCount} >= 0 AND ${table.updatedCount} >= 0 AND ${table.unchangedCount} >= 0 AND ${table.createdCount} + ${table.updatedCount} + ${table.unchangedCount} = ${table.receivedCount}`),
  index("one_c_material_batches_received_idx").on(table.receivedAt),
]);

export const oneCMaterialInboxTable = inventorySchema.table("one_c_material_inbox", {
  rowKey: text().primaryKey(),
  materialCode: text().notNull(),
  warehouseKey: text().notNull(),
  identityVersion: integer().notNull().default(1),
  accountKey: text().notNull().default("unspecified"),
  responsibleKey: text().notNull().default("unspecified"),
  responsibleCode: text(),
  responsibleExternalId: uuid(),
  supersededAt: timestamp({ withTimezone: true, mode: "date" }),
  materialExternalId: uuid(),
  warehouseExternalId: uuid(),
  payloadHash: varchar({ length: 64 }).notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull(),
  quantity: numeric({ precision: 18, scale: 3 }).notNull(),
  unitPrice: numeric({ precision: 18, scale: 2 }),
  sourceSnapshotAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
  lastBatchId: uuid().notNull().references(() => oneCMaterialImportBatchesTable.id, { onDelete: "restrict" }),
  lastRequestId: uuid().notNull(),
  receivedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  lastSeenAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
}, table => [
  unique("one_c_material_inbox_identity_unique").on(table.materialCode, table.warehouseKey, table.identityVersion, table.accountKey, table.responsibleKey),
  check("one_c_material_inbox_dimensions_check", sql`(${table.identityVersion} = 1 AND ${table.accountKey} = 'unspecified' AND ${table.responsibleKey} = 'unspecified') OR (${table.identityVersion} = 2 AND ${table.accountKey} <> 'unspecified' AND length(trim(${table.accountKey})) > 0)`),
  check("one_c_material_inbox_hash_check", sql`${table.payloadHash} ~ '^[0-9a-f]{64}$'`),
  check("one_c_material_inbox_price_check", sql`${table.unitPrice} IS NULL OR ${table.unitPrice} >= 0`),
  check("one_c_material_inbox_code_check", sql`length(trim(${table.materialCode})) > 0`),
  index("one_c_material_inbox_snapshot_idx").on(table.sourceSnapshotAt),
  index("one_c_material_inbox_material_guid_idx").on(table.materialExternalId),
  index("one_c_material_inbox_warehouse_guid_idx").on(table.warehouseExternalId),
  index("one_c_material_inbox_responsible_guid_idx").on(table.responsibleExternalId),
  index("one_c_material_inbox_current_idx").on(table.identityVersion, table.supersededAt),
]);

export const oneCMaterialImportBatchRowsTable = inventorySchema.table("one_c_material_import_batch_rows", {
  batchId: uuid().notNull().references(() => oneCMaterialImportBatchesTable.id, { onDelete: "restrict" }),
  rowKey: text().notNull(),
  payloadHash: varchar({ length: 64 }).notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull(),
}, table => [
  primaryKey({ name: "one_c_material_batch_rows_pk", columns: [table.batchId, table.rowKey] }),
  check("one_c_material_batch_rows_hash_check", sql`${table.payloadHash} ~ '^[0-9a-f]{64}$'`),
  index("one_c_material_batch_rows_identity_idx").on(table.rowKey),
]);

export const oneCFixedAssetInboxTable = inventorySchema.table(
  "one_c_fixed_asset_inbox",
  {
    externalId: text().primaryKey(),
    payloadHash: varchar({ length: 64 }).notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    receivedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    lastBatchId: uuid(),
    lastRequestId: uuid(),
    lastSeenAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    check("one_c_fixed_asset_inbox_payload_hash_check", sql`${table.payloadHash} ~ '^[0-9a-f]{64}$'`),
    index("one_c_fixed_asset_inbox_updated_at_idx").on(table.updatedAt),
  ],
);

const binaryData = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

export const roomPassportsTable = inventorySchema.table("room_passports", {
  roomId: uuid().primaryKey().references((): AnyPgColumn => roomsTable.id, { onDelete: "cascade" }),
  status: varchar({ length: 24, enum: PASSPORT_STATUSES }).notNull().default("not_started"),
  version: integer().notNull().default(0),
  fileId: uuid(),
  fileName: varchar({ length: 240 }),
  fileSize: integer(),
  binaryData: binaryData(),
  uploadedBy: uuid().references((): AnyPgColumn => usersTable.id, { onDelete: "restrict" }),
  submittedBy: uuid().references((): AnyPgColumn => usersTable.id, { onDelete: "restrict" }),
  rejectionReason: varchar({ length: 24, enum: PASSPORT_REJECTION_REASONS }),
  rejectionComment: varchar({ length: 1000 }),
}, table => [
  check("room_passports_version_check", sql`${table.version} >= 0`),
  check("room_passports_status_check", sql`${table.status} in ('not_started','in_progress','in_review','needs_correction','approved')`),
  check("room_passports_file_check", sql`(${table.fileId} is null and ${table.fileName} is null and ${table.fileSize} is null and ${table.binaryData} is null and ${table.uploadedBy} is null) or (${table.fileId} is not null and ${table.fileName} is not null and length(${table.fileName}) > 0 and ${table.fileSize} between 1 and 20971520 and ${table.binaryData} is not null and octet_length(${table.binaryData}) = ${table.fileSize} and ${table.uploadedBy} is not null)`),
  check("room_passports_state_check", sql`(${table.status} <> 'not_started' or ${table.fileId} is null) and (${table.status} not in ('in_review','needs_correction','approved') or (${table.fileId} is not null and ${table.submittedBy} is not null)) and (${table.status} <> 'needs_correction' or ${table.rejectionReason} is not null)`),
  check("room_passports_reason_check", sql`${table.rejectionReason} is null or ${table.rejectionReason} in ('wrong_room','incomplete','incorrect','unreadable','unsigned','other')`),
  check("room_passports_other_comment_check", sql`${table.rejectionReason} is distinct from 'other' or (${table.rejectionComment} is not null and length(trim(${table.rejectionComment})) > 0)`),
  index("room_passports_status_idx").on(table.status),
]);

export const authRoleEnum = inventorySchema.enum("auth_role", USER_ROLES);
// Audit snapshots are immutable historical facts. Keep the retired owner
// label only in this dedicated enum while active users use USER_ROLES.
const AUDIT_ACTOR_ROLE_SNAPSHOTS = [
  ...USER_ROLES,
  "owner",
] as const;
export const auditActorRoleSnapshotEnum = inventorySchema.enum(
  "audit_actor_role_snapshot",
  AUDIT_ACTOR_ROLE_SNAPSHOTS,
);
export const recordStatusEnum = inventorySchema.enum(
  "record_status",
  RECORD_STATUSES,
);
export const itemStatusEnum = inventorySchema.enum(
  "item_status",
  ITEM_STATUSES,
);
export const inventoryNumberKindEnum = inventorySchema.enum(
  "inventory_number_kind",
  INVENTORY_NUMBER_KINDS,
);
export const qrFormatEnum = inventorySchema.enum("qr_format", QR_FORMATS);
export const qrTargetKindEnum = inventorySchema.enum(
  "qr_target_kind",
  QR_TARGET_KINDS,
);
export const qrRoleEnum = inventorySchema.enum("qr_role", QR_ROLES);
export const qrStatusEnum = inventorySchema.enum("qr_status", QR_STATUSES);
export const photoPurposeEnum = inventorySchema.enum(
  "photo_purpose",
  PHOTO_PURPOSES,
);
export const photoStatusEnum = inventorySchema.enum(
  "photo_status",
  PHOTO_STATUSES,
);
export const responsibilitySourceEnum = inventorySchema.enum(
  "responsibility_source",
  RESPONSIBILITY_SOURCES,
);
export const transferStatusEnum = inventorySchema.enum(
  "transfer_status",
  TRANSFER_STATUSES,
);
export const transferOverrideOutcomeEnum = inventorySchema.enum(
  "transfer_override_outcome",
  TRANSFER_OVERRIDE_OUTCOMES,
);
export const inspectionStatusEnum = inventorySchema.enum(
  "inspection_status",
  INSPECTION_STATUSES,
);
export const itemResultValueEnum = inventorySchema.enum(
  "item_result_value",
  ITEM_RESULT_VALUES,
);
export const decisionRecipientKindEnum = inventorySchema.enum(
  "decision_recipient_kind",
  DECISION_RECIPIENT_KINDS,
);
export const decisionStatusEnum = inventorySchema.enum(
  "decision_status",
  DECISION_STATUSES,
);
export const decisionResolutionEnum = inventorySchema.enum(
  "decision_resolution",
  DECISION_RESOLUTIONS,
);
export const notificationEventTypeEnum = inventorySchema.enum(
  "notification_event_type",
  NOTIFICATION_EVENT_TYPES,
);
export const notificationSubjectKindEnum = inventorySchema.enum(
  "notification_subject_kind",
  NOTIFICATION_SUBJECT_KINDS,
);
export const notificationAudienceKindEnum = inventorySchema.enum(
  "notification_audience_kind",
  NOTIFICATION_AUDIENCE_KINDS,
);
export const notificationMailboxKindEnum = inventorySchema.enum(
  "notification_mailbox_kind",
  NOTIFICATION_MAILBOX_KINDS,
);
export const auditSubjectKindEnum = inventorySchema.enum(
  "audit_subject_kind",
  AUDIT_SUBJECT_KINDS,
);
export const itemConditionEnum = inventorySchema.enum(
  "item_condition",
  ITEM_CONDITIONS,
);
export const connectionStatusEnum = inventorySchema.enum(
  "connection_status",
  CONNECTION_STATUSES,
);
export const serviceRequestTypeEnum = inventorySchema.enum(
  "service_request_type",
  SERVICE_REQUEST_TYPES,
);
export const serviceRequestStatusEnum = inventorySchema.enum(
  "service_request_status",
  SERVICE_REQUEST_STATUSES,
);
export const idempotencyStateEnum = inventorySchema.enum(
  "idempotency_state",
  IDEMPOTENCY_STATES,
);

export const tmcTransferRequestStatusEnum = inventorySchema.enum(
  "tmc_transfer_request_status",
  TMC_TRANSFER_REQUEST_STATUSES,
);
export const tmcTransferItemResultEnum = inventorySchema.enum(
  "tmc_transfer_item_result",
  TMC_TRANSFER_ITEM_RESULTS,
);

export const userCodeSequence = inventorySchema.sequence(
  "user_code_sequence",
  {
    startWith: 1,
    increment: 1,
    minValue: 1,
    cache: 1,
  },
);

export const passwordResetGenerationSequence = inventorySchema.sequence(
  "password_reset_generation_sequence",
  { startWith: 1, increment: 1, minValue: 1, cache: 1 },
);
export const inventorySectionEnum = inventorySchema.enum(
  "inventory_section",
  INVENTORY_SECTIONS,
);
export const itEquipmentTypeEnum = inventorySchema.enum(
  "it_equipment_type",
  IT_EQUIPMENT_TYPES,
);

export const localBarcodeSequence = inventorySchema.sequence(
  "local_barcode_sequence",
  { startWith: 1, increment: 1, minValue: 1, cache: 1 },
);

export const settingsTable = inventorySchema.table(
  "settings",
  {
    id: text().primaryKey(),
    payload: jsonb().$type<AppSettings>().notNull(),
    version: integer().notNull().default(1),
    updatedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("settings_id_check", sql`${table.id} = 'global'`),
    check("settings_version_check", sql`${table.version} > 0`),
  ],
);

export const usersTable = inventorySchema.table(
  "users",
  {
    id: uuid().primaryKey(),
    code: varchar({ length: 32 }).notNull().unique(),
    email: varchar({ length: 254 }).notNull().unique(),
    fullName: varchar({ length: 120 }).notNull(),
    iin: varchar({ length: 12 }),
    orgUnit: varchar({ length: 255 }),
    position: varchar({ length: 255 }),
    tutorId: varchar({ length: 64 }),
    defaultRoomId: uuid().references((): AnyPgColumn => roomsTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    role: authRoleEnum().notNull(),
    phone: varchar({ length: 32 }),
    emailVerified: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    version: integer().notNull().default(1),
    createdAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    deactivatedAt: timestamp({ withTimezone: true, mode: "date" }),
    deletedAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    check(
      "users_email_normalized_check",
      sql`${table.email} = lower(btrim(${table.email}))`,
    ),
    check(
      "users_iin_format_check",
      sql`${table.iin} IS NULL OR ${table.iin} ~ '^[0-9]{12}$'`,
    ),
    uniqueIndex("users_active_iin_unique")
      .on(table.iin)
      .where(sql`${table.deletedAt} IS NULL AND ${table.iin} IS NOT NULL`),
    index("users_iin_lookup_idx").on(table.iin),
    check("users_version_positive_check", sql`${table.version} > 0`),
    check(
      "users_deactivated_state_check",
      sql`${table.isActive} OR ${table.deactivatedAt} IS NOT NULL`,
    ),
  ],
);

export const assetLossCasesTable = inventorySchema.table(
  "asset_loss_cases",
  {
    id: uuid().primaryKey(),
    employeeId: uuid().notNull().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    itemId: uuid().notNull().references(() => itemsTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    responsibilityPeriodId: uuid().references(() => responsibilityPeriodsTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    status: varchar({ length: 32 }).notNull().default("payment_pending"),
    amount: numeric({ precision: 14, scale: 2 }).notNull(),
    currency: varchar({ length: 3 }).notNull().default("KZT"),
    receiptPhotoId: uuid().references(() => photosTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    submittedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    submittedAt: timestamp({ withTimezone: true, mode: "date" }),
    reviewedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    reviewedAt: timestamp({ withTimezone: true, mode: "date" }),
    reviewResult: varchar({ length: 16 }),
    reviewComment: varchar({ length: 1000 }),
    createdAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    closedAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    check("asset_loss_cases_amount_check", sql`${table.amount} >= 0`),
    check("asset_loss_cases_currency_check", sql`${table.currency} = 'KZT'`),
    check(
      "asset_loss_cases_open_responsibility_snapshot_check",
      sql`${table.status} = 'closed' OR ${table.responsibilityPeriodId} IS NOT NULL`,
    ),
    check(
      "asset_loss_cases_status_check",
      sql`${table.status} IN ('payment_pending', 'accounting_review', 'rejected', 'closed')`,
    ),
    check(
      "asset_loss_cases_state_check",
      sql`(
        ${table.status} = 'payment_pending'
        AND ${table.receiptPhotoId} IS NULL
        AND ${table.submittedBy} IS NULL AND ${table.submittedAt} IS NULL
        AND ${table.reviewedBy} IS NULL AND ${table.reviewedAt} IS NULL
        AND ${table.reviewResult} IS NULL AND ${table.reviewComment} IS NULL
        AND ${table.closedAt} IS NULL
      ) OR (
        ${table.status} = 'accounting_review'
        AND ${table.receiptPhotoId} IS NOT NULL
        AND ${table.submittedBy} IS NOT NULL AND ${table.submittedAt} IS NOT NULL
        AND ${table.reviewedBy} IS NULL AND ${table.reviewedAt} IS NULL
        AND ${table.reviewResult} IS NULL AND ${table.closedAt} IS NULL
      ) OR (
        ${table.status} = 'rejected'
        AND ${table.receiptPhotoId} IS NOT NULL
        AND ${table.submittedBy} IS NOT NULL AND ${table.submittedAt} IS NOT NULL
        AND ${table.reviewedBy} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL
        AND ${table.reviewResult} = 'rejected' AND ${table.closedAt} IS NULL
      ) OR (
        ${table.status} = 'closed'
        AND ${table.receiptPhotoId} IS NOT NULL
        AND ${table.submittedBy} IS NOT NULL AND ${table.submittedAt} IS NOT NULL
        AND ${table.reviewedBy} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL
        AND ${table.reviewResult} = 'approved' AND ${table.closedAt} IS NOT NULL
      )`,
    ),
    index("asset_loss_cases_employee_status_idx").on(table.employeeId, table.status),
    uniqueIndex("asset_loss_cases_open_item_unique")
      .on(table.itemId)
      .where(sql`${table.status} <> 'closed'`),
  ],
);

export const assetLossCaseEventsTable = inventorySchema.table(
  "asset_loss_case_events",
  {
    id: uuid().primaryKey(),
    lossCaseId: uuid().notNull().references(() => assetLossCasesTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    fromStatus: varchar({ length: 32 }),
    toStatus: varchar({ length: 32 }).notNull(),
    actorId: uuid().notNull().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    comment: varchar({ length: 1000 }),
    occurredAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "asset_loss_case_events_status_check",
      sql`(${table.fromStatus} IS NULL OR ${table.fromStatus} IN ('payment_pending', 'accounting_review', 'rejected', 'closed'))
          AND ${table.toStatus} IN ('payment_pending', 'accounting_review', 'rejected', 'closed')
          AND ${table.fromStatus} IS DISTINCT FROM ${table.toStatus}`,
    ),
    index("asset_loss_case_events_case_time_idx").on(table.lossCaseId, table.occurredAt),
  ],
);

export const userExternalIdentitiesTable = inventorySchema.table(
  "user_external_identities",
  {
    provider: varchar({ length: 32 }).notNull(),
    subject: varchar({ length: 255 }).notNull(),
    userId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    emailAtLink: varchar({ length: 254 }).notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "user_external_identities_pk",
      columns: [table.provider, table.subject],
    }),
    unique("user_external_identities_provider_user_unique").on(
      table.provider,
      table.userId,
    ),
    check(
      "user_external_identities_provider_check",
      sql`${table.provider} IN ('google', 'yessenov')`,
    ),
    check(
      "user_external_identities_email_normalized_check",
      sql`${table.emailAtLink} = lower(btrim(${table.emailAtLink}))`,
    ),
  ],
);

export const userPasswordCredentialsTable = inventorySchema.table(
  "user_password_credentials",
  {
    userId: uuid()
      .primaryKey()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "cascade",
      }),
    algorithm: varchar({ length: 16 }).notNull().default("scrypt"),
    salt: text().notNull(),
    hash: text().notNull(),
    scryptN: integer().notNull().default(16_384),
    scryptR: integer().notNull().default(8),
    scryptP: integer().notNull().default(5),
    keyLength: integer().notNull().default(64),
    updatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    check(
      "user_password_credentials_algorithm_check",
      sql`${table.algorithm} = 'scrypt'`,
    ),
    check(
      "user_password_credentials_hash_check",
      sql`${table.hash} ~ '^[0-9a-f]{128}$'`,
    ),
    check(
      "user_password_credentials_parameters_check",
      sql`${table.scryptN} = 16384 AND ${table.scryptR} = 8 AND ${table.scryptP} in (1, 5) AND ${table.keyLength} = 64`,
    ),
  ],
);

export const passwordResetChallengesTable = inventorySchema.table(
  "password_reset_challenges",
  {
    id: uuid().primaryKey(),
    emailKey: varchar({ length: 64 }).notNull(),
    codeDigest: varchar({ length: 64 }).notNull().unique(),
    status: varchar({ length: 16 }).notNull(),
    generation: bigint({ mode: "number" })
      .notNull()
      .default(sql`nextval('"yu_inventory"."password_reset_generation_sequence"')`),
    attempts: integer().notNull().default(0),
    expiresAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("password_reset_challenges_status_check", sql`${table.status} in ('pending', 'delivered')`),
    check("password_reset_challenges_attempts_check", sql`${table.attempts} between 0 and 5`),
    uniqueIndex("password_reset_challenges_delivered_email_unique")
      .on(table.emailKey)
      .where(sql`${table.status} = 'delivered'`),
    index("password_reset_challenges_expiry_idx").on(table.expiresAt),
  ],
);

export const securityRateLimitsTable = inventorySchema.table(
  "security_rate_limits",
  {
    namespace: varchar({ length: 64 }).notNull(),
    keyDigest: varchar({ length: 64 }).notNull(),
    windowStart: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    count: integer().notNull().default(1),
    expiresAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "security_rate_limits_pk",
      columns: [table.namespace, table.keyDigest, table.windowStart],
    }),
    check("security_rate_limits_count_check", sql`${table.count} >= 1`),
    index("security_rate_limits_expiry_idx").on(table.expiresAt),
  ],
);

export const authBootstrapTable = inventorySchema.table(
  "auth_bootstrap",
  {
    singleton: boolean().primaryKey().default(true),
    completedAt: timestamp({ withTimezone: true, mode: "date" }),
    firstAdminUserId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    check("auth_bootstrap_singleton_check", sql`${table.singleton} = true`),
    check(
      "auth_bootstrap_completion_check",
      sql`(${table.completedAt} IS NULL) = (${table.firstAdminUserId} IS NULL)`,
    ),
  ],
);

export const buildingsTable = inventorySchema.table(
  "buildings",
  {
    id: uuid().primaryKey(),
    name: varchar({ length: 120 }).notNull(),
    nameKey: text().notNull(),
    address: varchar({ length: 300 }).notNull(),
    addressKey: text().notNull(),
    status: recordStatusEnum().notNull().default("active"),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    updatedBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    archivedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp({ withTimezone: true, mode: "date" }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check(
      "buildings_display_values_check",
      sql`btrim(${table.name}) <> '' AND btrim(${table.nameKey}) <> '' AND btrim(${table.address}) <> '' AND btrim(${table.addressKey}) <> ''`,
    ),
    check(
      "buildings_archive_state_check",
      sql`(${table.status} = 'active' AND ${table.archivedAt} IS NULL AND ${table.archivedBy} IS NULL)
          OR (${table.status} = 'archived' AND ${table.archivedAt} IS NOT NULL AND ${table.archivedBy} IS NOT NULL)`,
    ),
    check("buildings_version_check", sql`${table.version} > 0`),
    index("buildings_status_idx").on(table.status),
    index("buildings_name_address_key_idx").on(
      table.nameKey,
      table.addressKey,
    ),
    index("buildings_created_by_idx").on(table.createdBy),
    index("buildings_updated_by_idx").on(table.updatedBy),
  ],
);

export const roomsTable = inventorySchema.table(
  "rooms",
  {
    id: uuid().primaryKey(),
    buildingId: uuid()
      .notNull()
      .references(() => buildingsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    designation: varchar({ length: 80 }).notNull(),
    designationKey: text().notNull(),
    apartment: jsonb().$type<import("@/lib/contracts/inventory-locations").ApartmentAddress>(),
    floorNumber: integer().notNull(),
    floorLabel: varchar({ length: 40 }),
    primaryResponsibleId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    accessMode: varchar({ length: 16 }).notNull().default("open"),
    status: recordStatusEnum().notNull().default("active"),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    updatedBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    archivedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp({ withTimezone: true, mode: "date" }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check(
      "rooms_display_values_check",
      sql`btrim(${table.designation}) <> '' AND btrim(${table.designationKey}) <> ''
          AND (${table.floorLabel} IS NULL OR btrim(${table.floorLabel}) <> '')`,
    ),
    check(
      "rooms_floor_number_check",
      sql`${table.floorNumber} BETWEEN -5 AND 200`,
    ),
    check(
      "rooms_access_mode_check",
      sql`${table.accessMode} in ('open', 'closed')`,
    ),
    check(
      "rooms_archive_state_check",
      sql`(${table.status} = 'active' AND ${table.archivedAt} IS NULL AND ${table.archivedBy} IS NULL)
          OR (${table.status} = 'archived' AND ${table.archivedAt} IS NOT NULL AND ${table.archivedBy} IS NOT NULL)`,
    ),
    check("rooms_version_check", sql`${table.version} > 0`),
    index("rooms_building_idx").on(table.buildingId),
    index("rooms_building_status_idx").on(table.buildingId, table.status),
    index("rooms_lookup_idx").on(
      table.buildingId,
      table.floorNumber,
      table.designationKey,
    ),
    unique("rooms_id_building_unique").on(
      table.id,
      table.buildingId,
    ),
    index("rooms_created_by_idx").on(table.createdBy),
    index("rooms_updated_by_idx").on(table.updatedBy),
    index("rooms_primary_responsible_idx").on(table.primaryResponsibleId),
  ],
);

export const inspectionsTable = inventorySchema.table(
  "inspections",
  {
    id: uuid().primaryKey(),
    name: varchar({ length: 120 }).notNull(),
    technicianId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    status: inspectionStatusEnum().notNull().default("draft"),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    deadlineAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    walkthroughCompletedAt: timestamp({
      withTimezone: true,
      mode: "date",
    }),
    confirmedAt: timestamp({ withTimezone: true, mode: "date" }),
    cancelledAt: timestamp({ withTimezone: true, mode: "date" }),
    cancelledBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    cancelReason: varchar({ length: 1000 }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check("inspections_name_check", sql`btrim(${table.name}) <> ''`),
    check(
      "inspections_state_check",
      sql`(
            ${table.status} = 'draft'
            AND ${table.walkthroughCompletedAt} IS NULL
            AND ${table.confirmedAt} IS NULL
            AND ${table.cancelledAt} IS NULL
            AND ${table.cancelledBy} IS NULL
            AND ${table.cancelReason} IS NULL
          ) OR (
            ${table.status} = 'awaiting_decisions'
            AND ${table.walkthroughCompletedAt} IS NOT NULL
            AND ${table.confirmedAt} IS NULL
            AND ${table.cancelledAt} IS NULL
            AND ${table.cancelledBy} IS NULL
            AND ${table.cancelReason} IS NULL
          ) OR (
            ${table.status} = 'confirmed'
            AND ${table.walkthroughCompletedAt} IS NOT NULL
            AND ${table.confirmedAt} IS NOT NULL
            AND ${table.cancelledAt} IS NULL
            AND ${table.cancelledBy} IS NULL
            AND ${table.cancelReason} IS NULL
          ) OR (
            ${table.status} = 'cancelled'
            AND ${table.walkthroughCompletedAt} IS NULL
            AND ${table.confirmedAt} IS NULL
            AND ${table.cancelledAt} IS NOT NULL
            AND ${table.cancelledBy} IS NOT NULL
            AND ${table.cancelReason} IS NOT NULL
            AND btrim(${table.cancelReason}) <> ''
          )`,
    ),
    check("inspections_version_check", sql`${table.version} > 0`),
    index("inspections_technician_status_idx").on(
      table.technicianId,
      table.status,
    ),
    index("inspections_status_created_at_idx").on(
      table.status,
      table.createdAt,
    ),
    index("inspections_created_by_idx").on(table.createdBy),
  ],
);

export const itemsTable = inventorySchema.table(
  "items",
  {
    id: uuid().primaryKey(),
    name: varchar({ length: 160 }).notNull(),
    description: text(),
    itemType: varchar({ length: 120 }).notNull().default("electronics"),
    itemSection: inventorySectionEnum().notNull().default("general"),
    itType: itEquipmentTypeEnum(),
    brand: varchar({ length: 120 }),
    model: varchar({ length: 160 }),
    oneCCode: varchar({ length: 64 }),
    quantity: integer().notNull().default(1),
    unitPrice: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    roomId: uuid()
      .notNull()
      .references(() => roomsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    inventoryNumberKind: inventoryNumberKindEnum().notNull(),
    inventoryNumber: varchar({ length: 64 }).notNull(),
    inventoryNumberKey: text().notNull(),
    status: itemStatusEnum().notNull().default("active"),
    isProject: boolean().notNull().default(false),
    condition: itemConditionEnum().notNull().default("good"),
    connectionStatus: connectionStatusEnum().notNull().default("not_applicable"),
    createdInInspectionId: uuid().references(() => inspectionsTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    updatedBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp({ withTimezone: true, mode: "date" }),
    archivedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    decommissionedUsageReason: text(),
    decommissionedUsageComment: text(),
    decommissionedUsageStartedAt: timestamp({ withTimezone: true, mode: "date" }),
    decommissionedUsageStartedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check(
      "items_display_values_check",
      sql`btrim(${table.name}) <> ''
          AND (${table.description} IS NULL OR btrim(${table.description}) <> '')
          AND (
            (${table.itemSection} = 'general' AND btrim(${table.itemType}) <> '' AND ${table.itType} IS NULL)
            OR
            (${table.itemSection} = 'it' AND ${table.itType} in ('wifi_access_point', 'camera') AND ${table.itemType} = ${table.itType}::text)
          )
          AND ((btrim(${table.inventoryNumber}) <> '' AND btrim(${table.inventoryNumberKey}) <> '')
            OR (${table.itemSection} = 'general' AND ${table.itemType} = 'components' AND ${table.inventoryNumber} = '' AND ${table.inventoryNumberKey} = ''))
          AND ${table.quantity} > 0
          AND ${table.unitPrice} >= 0`,
    ),
    check(
      "items_archive_state_check",
      sql`(${table.archivedAt} IS NULL) = (${table.archivedBy} IS NULL)`,
    ),
    check(
      "items_decommissioned_usage_check",
      sql`(
        ${table.status}::text = 'decommissioned_in_use'
        AND ${table.archivedAt} IS NOT NULL
        AND (${table.decommissionedUsageReason} IS NULL OR btrim(${table.decommissionedUsageReason}) <> '')
        AND (${table.decommissionedUsageComment} IS NULL OR btrim(${table.decommissionedUsageComment}) <> '')
        AND ${table.decommissionedUsageStartedAt} IS NOT NULL
        AND ${table.decommissionedUsageStartedBy} IS NOT NULL
      ) OR (
        ${table.status}::text <> 'decommissioned_in_use'
        AND ${table.decommissionedUsageReason} IS NULL
        AND ${table.decommissionedUsageComment} IS NULL
        AND ${table.decommissionedUsageStartedAt} IS NULL
        AND ${table.decommissionedUsageStartedBy} IS NULL
      )`,
    ),
    check("items_version_check", sql`${table.version} > 0`),
    index("items_room_status_idx").on(table.roomId, table.status),
    index("items_status_idx").on(table.status),
    index("items_section_status_idx").on(table.itemSection, table.status),
    index("items_inventory_number_key_idx").on(table.inventoryNumberKey),
    index("items_created_in_inspection_idx").on(
      table.createdInInspectionId,
    ),
    index("items_created_by_idx").on(table.createdBy),
    index("items_updated_by_idx").on(table.updatedBy),
  ],
);

export const serviceRequestsTable = inventorySchema.table(
  "service_requests",
  {
    id: uuid().primaryKey(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    roomId: uuid()
      .notNull()
      .references(() => roomsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    authorId: uuid()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    source: varchar({ length: 16 }).notNull().default("internal"),
    externalRequestId: varchar({ length: 128 }),
    externalRequestHash: varchar({ length: 64 }),
    reporterName: varchar({ length: 160 }),
    requestedAction: varchar({ length: 24 }),
    type: serviceRequestTypeEnum().notNull(),
    description: text().notNull(),
    status: serviceRequestStatusEnum().notNull().default("new"),
    photoMediaType: varchar({ length: 32 }),
    photoByteSize: integer(),
    photoWidth: integer(),
    photoHeight: integer(),
    photoBinaryData: binaryData("photo_binary_data"),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    completedAt: timestamp({ withTimezone: true, mode: "date" }),
    updatedBy: uuid()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check(
      "service_requests_description_check",
      sql`btrim(${table.description}) <> ''`,
    ),
    check(
      "service_requests_photo_check",
      sql`(
            ${table.source} = 'internal'
            AND ${table.authorId} IS NOT NULL
            AND ${table.updatedBy} IS NOT NULL
            AND ${table.externalRequestId} IS NULL
            AND ${table.externalRequestHash} IS NULL
            AND ${table.reporterName} IS NULL
            AND ${table.requestedAction} IS NULL
            AND ${table.photoMediaType} = 'image/jpeg'
            AND ${table.photoByteSize} BETWEEN 1 AND 5242880
            AND ${table.photoWidth} BETWEEN 1 AND 1920
            AND ${table.photoHeight} BETWEEN 1 AND 1920
            AND ${table.photoWidth}::bigint * ${table.photoHeight}::bigint <= 2500000
            AND ${table.photoBinaryData} IS NOT NULL
          ) OR (
            ${table.source} = 'dormitory'
            AND ${table.authorId} IS NULL
            AND ${table.externalRequestId} IS NOT NULL
            AND btrim(${table.externalRequestId}) <> ''
            AND ${table.externalRequestHash} ~ '^[0-9a-f]{64}$'
            AND ${table.reporterName} IS NOT NULL
            AND btrim(${table.reporterName}) <> ''
            AND ${table.requestedAction} in ('repair', 'damaged', 'missing', 'other')
            AND ${table.photoMediaType} IS NULL
            AND ${table.photoByteSize} IS NULL
            AND ${table.photoWidth} IS NULL
            AND ${table.photoHeight} IS NULL
            AND ${table.photoBinaryData} IS NULL
          )`,
    ),
    check(
      "service_requests_completion_check",
      sql`(${table.status} = 'completed') = (${table.completedAt} IS NOT NULL)`,
    ),
    check("service_requests_version_check", sql`${table.version} > 0`),
    index("service_requests_status_created_idx").on(
      table.status,
      table.createdAt,
    ),
    index("service_requests_room_created_idx").on(table.roomId, table.createdAt),
    index("service_requests_item_created_idx").on(table.itemId, table.createdAt),
    index("service_requests_author_created_idx").on(
      table.authorId,
      table.createdAt,
    ),
    uniqueIndex("service_requests_dormitory_external_unique")
      .on(table.externalRequestId)
      .where(sql`${table.source} = 'dormitory'`),
    uniqueIndex("service_requests_open_item_unique")
      .on(table.itemId)
      .where(sql`${table.status} in ('new', 'in_progress')`),
  ],
);

export const itemComponentsTable = inventorySchema.table(
  "item_components",
  {
    leftItemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    rightItemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.leftItemId, table.rightItemId] }),
    check(
      "item_components_canonical_order_check",
      sql`${table.leftItemId} < ${table.rightItemId}`,
    ),
    index("item_components_right_item_idx").on(table.rightItemId),
    index("item_components_created_by_idx").on(table.createdBy),
  ],
);

export const itemInventoryNumberHistoryTable = inventorySchema.table(
  "item_inventory_number_history",
  {
    id: uuid().primaryKey(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    kind: inventoryNumberKindEnum().notNull(),
    value: varchar({ length: 64 }).notNull(),
    comparisonKey: text().notNull(),
    assignedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    assignedBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    replacedAt: timestamp({ withTimezone: true, mode: "date" }),
    replacedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    reason: varchar({ length: 1000 }),
  },
  (table) => [
    check(
      "item_inventory_number_history_value_check",
      sql`btrim(${table.value}) <> '' AND btrim(${table.comparisonKey}) <> ''`,
    ),
    check(
      "item_inventory_number_history_replacement_check",
      sql`(
            ${table.replacedAt} IS NULL
            AND ${table.replacedBy} IS NULL
            AND ${table.reason} IS NULL
          ) OR (
            ${table.replacedAt} IS NOT NULL
            AND ${table.replacedBy} IS NOT NULL
            AND ${table.replacedAt} >= ${table.assignedAt}
            AND ${table.reason} IS NOT NULL
            AND btrim(${table.reason}) <> ''
          )`,
    ),
    index("item_inventory_number_history_item_idx").on(
      table.itemId,
      table.assignedAt,
    ),
    index("item_inventory_number_history_key_idx").on(table.comparisonKey),
    uniqueIndex("item_inventory_number_history_open_item_unique")
      .on(table.itemId)
      .where(sql`${table.replacedAt} IS NULL`),
    index("item_inventory_number_history_assigned_by_idx").on(
      table.assignedBy,
    ),
  ],
);

export const qrIdentifiersTable = inventorySchema.table(
  "qr_identifiers",
  {
    id: uuid().primaryKey(),
    originalValue: text().notNull(),
    canonicalKey: text().notNull(),
    format: qrFormatEnum().notNull(),
    targetKind: qrTargetKindEnum().notNull(),
    role: qrRoleEnum().notNull(),
    status: qrStatusEnum().notNull().default("active"),
    buildingId: uuid().references(() => buildingsTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    roomId: uuid().references(() => roomsTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    itemId: uuid().references(() => itemsTable.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    revokedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    revokedAt: timestamp({ withTimezone: true, mode: "date" }),
    revokeReason: varchar({ length: 1000 }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check(
      "qr_identifiers_values_check",
      sql`btrim(${table.originalValue}) <> ''
          AND btrim(${table.canonicalKey}) <> ''
          AND octet_length(${table.originalValue}) <= 512
          AND octet_length(${table.canonicalKey}) <= 512`,
    ),
    check(
      "qr_identifiers_target_check",
      sql`num_nonnulls(${table.buildingId}, ${table.roomId}, ${table.itemId}) = 1
          AND (
            (${table.targetKind} = 'building' AND ${table.buildingId} IS NOT NULL)
            OR (${table.targetKind} = 'room' AND ${table.roomId} IS NOT NULL)
            OR (${table.targetKind} = 'item' AND ${table.itemId} IS NOT NULL)
          )`,
    ),
    check(
      "qr_identifiers_revocation_check",
      sql`(
            ${table.status} = 'active'
            AND ${table.revokedBy} IS NULL
            AND ${table.revokedAt} IS NULL
            AND ${table.revokeReason} IS NULL
          ) OR (
            ${table.status} = 'revoked'
            AND ${table.revokedBy} IS NOT NULL
            AND ${table.revokedAt} IS NOT NULL
            AND ${table.revokeReason} IS NOT NULL
            AND btrim(${table.revokeReason}) <> ''
          )`,
    ),
    check(
      "qr_identifiers_generated_format_check",
      sql`${table.format} <> 'generated_v1'
          OR (
            ${table.role} = 'primary'
            AND ${table.canonicalKey} ~ '^YUQ1:[0-9A-HJKMNP-TV-Z]{26}$'
          )`,
    ),
    check("qr_identifiers_version_check", sql`${table.version} > 0`),
    uniqueIndex("qr_identifiers_canonical_key_unique").on(
      table.canonicalKey,
    ),
    uniqueIndex("qr_identifiers_active_primary_building_unique")
      .on(table.buildingId)
      .where(
        sql`${table.status} = 'active' AND ${table.role} = 'primary' AND ${table.buildingId} IS NOT NULL`,
      ),
    uniqueIndex("qr_identifiers_active_primary_room_unique")
      .on(table.roomId)
      .where(
        sql`${table.status} = 'active' AND ${table.role} = 'primary' AND ${table.roomId} IS NOT NULL`,
      ),
    uniqueIndex("qr_identifiers_active_primary_item_unique")
      .on(table.itemId)
      .where(
        sql`${table.status} = 'active' AND ${table.role} = 'primary' AND ${table.itemId} IS NOT NULL`,
      ),
    index("qr_identifiers_building_status_idx").on(
      table.buildingId,
      table.status,
    ),
    index("qr_identifiers_room_status_idx").on(
      table.roomId,
      table.status,
    ),
    index("qr_identifiers_item_status_idx").on(
      table.itemId,
      table.status,
    ),
    index("qr_identifiers_created_by_idx").on(table.createdBy),
  ],
);

export const itemNetworkAddressesTable = inventorySchema.table(
  "item_network_addresses",
  {
    id: uuid().primaryKey().defaultRandom(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    position: integer().notNull(),
    deviceLabel: text(),
    ipAddress: text(),
    macAddress: text(),
  },
  (table) => [
    check("item_network_addresses_position_check", sql`${table.position} >= 0`),
    check(
      "item_network_addresses_nonempty_check",
      sql`coalesce(btrim(${table.deviceLabel}), '') <> ''
          OR coalesce(btrim(${table.ipAddress}), '') <> ''
          OR coalesce(btrim(${table.macAddress}), '') <> ''`,
    ),
    uniqueIndex("item_network_addresses_item_position_unique").on(
      table.itemId,
      table.position,
    ),
    index("item_network_addresses_item_idx").on(table.itemId),
  ],
);

export const barcodeRegistryTable = inventorySchema.table(
  "barcode_registry",
  {
    canonicalKey: text().notNull(),
    originalValue: varchar({ length: 128 }).notNull(),
    kind: varchar({ length: 16 }).notNull(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    localGroupId: uuid().unique().references(
      (): AnyPgColumn => localItemGroupsTable.id,
      { onDelete: "restrict", onUpdate: "restrict" },
    ),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "barcode_registry_pk",
      columns: [table.canonicalKey, table.itemId],
    }),
    check(
      "barcode_registry_values_check",
      sql`btrim(${table.canonicalKey}) <> ''
          AND btrim(${table.originalValue}) <> ''
          AND ${table.kind} in ('official', 'local')
          AND ((${table.kind} = 'official' AND ${table.localGroupId} IS NULL)
            OR (${table.kind} = 'local' AND ${table.localGroupId} IS NOT NULL))`,
    ),
    index("barcode_registry_item_idx").on(table.itemId),
    index("barcode_registry_key_idx").on(table.canonicalKey),
  ],
);

export const localItemGroupsTable = inventorySchema.table(
  "local_item_groups",
  {
    id: uuid().primaryKey(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    parentGroupId: uuid().references(
      (): AnyPgColumn => localItemGroupsTable.id,
      { onDelete: "restrict", onUpdate: "restrict" },
    ),
    sequenceNumber: bigint({ mode: "bigint" }).notNull().unique(),
    barcodeValue: varchar({ length: 128 }).notNull(),
    barcodeKey: text().notNull().unique(),
    quantity: integer().notNull(),
    responsibleUserId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    roomId: uuid()
      .notNull()
      .references(() => roomsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    previousResponsibleUserId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    previousRoomId: uuid().references(() => roomsTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    transferredAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    status: varchar({ length: 16 }).notNull().default("active"),
    cancelledBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    cancelledAt: timestamp({ withTimezone: true, mode: "date" }),
    cancellationReason: varchar({ length: 1000 }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check("local_item_groups_quantity_check", sql`${table.quantity} > 0`),
    check("local_item_groups_sequence_check", sql`${table.sequenceNumber} > 0`),
    check("local_item_groups_version_check", sql`${table.version} > 0`),
    check(
      "local_item_groups_barcode_check",
      sql`btrim(${table.barcodeValue}) <> '' AND btrim(${table.barcodeKey}) <> ''`,
    ),
    check(
      "local_item_groups_cancellation_check",
      sql`(${table.status} = 'active'
          AND ${table.cancelledBy} IS NULL
          AND ${table.cancelledAt} IS NULL
          AND ${table.cancellationReason} IS NULL)
        OR (${table.status} = 'cancelled'
          AND ${table.cancelledBy} IS NOT NULL
          AND ${table.cancelledAt} IS NOT NULL
          AND ${table.cancellationReason} IS NOT NULL
          AND btrim(${table.cancellationReason}) <> '')`,
    ),
    index("local_item_groups_item_status_idx").on(table.itemId, table.status),
    index("local_item_groups_responsible_status_idx").on(
      table.responsibleUserId,
      table.status,
    ),
    index("local_item_groups_parent_idx").on(table.parentGroupId),
  ],
);

export const localItemGroupEventsTable = inventorySchema.table(
  "local_item_group_events",
  {
    id: uuid().primaryKey(),
    groupId: uuid()
      .notNull()
      .references(() => localItemGroupsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    eventType: varchar({ length: 16 }).notNull(),
    actorId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    fromResponsibleUserId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    toResponsibleUserId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    quantity: integer().notNull(),
    roomId: uuid()
      .notNull()
      .references(() => roomsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    reason: varchar({ length: 1000 }),
    occurredAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "local_item_group_events_values_check",
      sql`${table.eventType} in ('created', 'transferred', 'split', 'cancelled')
          AND ${table.quantity} > 0
          AND (${table.reason} IS NULL OR btrim(${table.reason}) <> '')`,
    ),
    index("local_item_group_events_group_time_idx").on(
      table.groupId,
      table.occurredAt,
    ),
  ],
);

export const responsibilityPeriodsTable = inventorySchema.table(
  "responsibility_periods",
  {
    id: uuid().primaryKey(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    responsibleUserId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    source: responsibilitySourceEnum().notNull(),
    startedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    startedBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    endedAt: timestamp({ withTimezone: true, mode: "date" }),
    endedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    endReason: varchar({ length: 1000 }),
  },
  (table) => [
    check(
      "responsibility_periods_acceptance_actor_check",
      sql`${table.source} <> 'accepted'
          OR ${table.startedBy} = ${table.responsibleUserId}`,
    ),
    check(
      "responsibility_periods_end_state_check",
      sql`(
            ${table.endedAt} IS NULL
            AND ${table.endedBy} IS NULL
            AND ${table.endReason} IS NULL
          ) OR (
            ${table.endedAt} IS NOT NULL
            AND ${table.endedBy} IS NOT NULL
            AND ${table.endedAt} >= ${table.startedAt}
            AND ${table.endReason} IS NOT NULL
            AND btrim(${table.endReason}) <> ''
          )`,
    ),
    index("responsibility_periods_item_time_idx").on(
      table.itemId,
      table.startedAt,
    ),
    index("responsibility_periods_user_open_idx").on(
      table.responsibleUserId,
      table.endedAt,
    ),
    index("responsibility_periods_started_by_idx").on(table.startedBy),
    uniqueIndex("responsibility_periods_open_item_unique")
      .on(table.itemId)
      .where(sql`${table.endedAt} IS NULL`),
    unique("responsibility_periods_tmc_snapshot_unique").on(
      table.id,
      table.itemId,
      table.responsibleUserId,
    ),
  ],
);

export const transfersTable = inventorySchema.table(
  "transfers",
  {
    id: uuid().primaryKey(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    requestedBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    proposedResponsibleId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    currentResponsibleIdAtRequest: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    status: transferStatusEnum()
      .notNull()
      .default("pending_current_owner"),
    requestedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    closedAt: timestamp({ withTimezone: true, mode: "date" }),
    closedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    decisionComment: varchar({ length: 1000 }),
    administrativeReason: varchar({ length: 1000 }),
    overrideOutcome: transferOverrideOutcomeEnum(),
    overrideResponsibleId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check(
      "transfers_requester_is_proposed_check",
      sql`${table.requestedBy} = ${table.proposedResponsibleId}`,
    ),
    check(
      "transfers_distinct_responsible_users_check",
      sql`${table.proposedResponsibleId} <> ${table.currentResponsibleIdAtRequest}`,
    ),
    check(
      "transfers_state_check",
      sql`(
            ${table.status} = 'pending_current_owner'
            AND ${table.closedAt} IS NULL
            AND ${table.closedBy} IS NULL
            AND ${table.decisionComment} IS NULL
            AND ${table.administrativeReason} IS NULL
            AND ${table.overrideOutcome} IS NULL
            AND ${table.overrideResponsibleId} IS NULL
          ) OR (
            ${table.status} <> 'pending_current_owner'
            AND ${table.closedAt} IS NOT NULL
            AND ${table.closedBy} IS NOT NULL
          )`,
    ),
    check(
      "transfers_closure_actor_check",
      sql`${table.status} = 'pending_current_owner'
          OR (
            ${table.status} IN ('confirmed', 'rejected')
            AND ${table.closedBy} = ${table.currentResponsibleIdAtRequest}
          ) OR (
            ${table.status} = 'cancelled'
            AND ${table.closedBy} = ${table.requestedBy}
          ) OR ${table.status} = 'overridden'`,
    ),
    check(
      "transfers_decision_comment_check",
      sql`(
            ${table.status} = 'rejected'
            AND ${table.decisionComment} IS NOT NULL
            AND btrim(${table.decisionComment}) <> ''
          ) OR (
            ${table.status} <> 'rejected'
            AND ${table.decisionComment} IS NULL
          )`,
    ),
    check(
      "transfers_override_state_check",
      sql`(
            ${table.status} = 'overridden'
            AND ${table.administrativeReason} IS NOT NULL
            AND btrim(${table.administrativeReason}) <> ''
            AND (
              (
                ${table.overrideOutcome} = 'assigned'
                AND ${table.overrideResponsibleId} IS NOT NULL
              ) OR (
                ${table.overrideOutcome} = 'released'
                AND ${table.overrideResponsibleId} IS NULL
              )
            )
          ) OR (
            ${table.status} <> 'overridden'
            AND ${table.administrativeReason} IS NULL
            AND ${table.overrideOutcome} IS NULL
            AND ${table.overrideResponsibleId} IS NULL
          )`,
    ),
    check("transfers_version_check", sql`${table.version} > 0`),
    uniqueIndex("transfers_pending_item_unique")
      .on(table.itemId)
      .where(sql`${table.status} = 'pending_current_owner'`),
    index("transfers_item_status_idx").on(table.itemId, table.status),
    index("transfers_current_owner_status_idx").on(
      table.currentResponsibleIdAtRequest,
      table.status,
    ),
    index("transfers_proposed_owner_status_idx").on(
      table.proposedResponsibleId,
      table.status,
    ),
    index("transfers_requested_by_idx").on(table.requestedBy),
    index("transfers_override_responsible_idx").on(
      table.overrideResponsibleId,
    ),
  ],
);

export const tmcTransferRequestsTable = inventorySchema.table(
  "tmc_transfer_requests",
  {
    id: uuid().primaryKey(),
    initiatorId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    recipientId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    status: tmcTransferRequestStatusEnum().notNull().default("pending"),
    comment: varchar({ length: 1000 }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now() + interval '24 hours'`),
    closedAt: timestamp({ withTimezone: true, mode: "date" }),
    closedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    isAdministrativeDecision: boolean().notNull().default(false),
    administrativeReason: varchar({ length: 1000 }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check(
      "tmc_transfer_requests_participants_check",
      sql`${table.initiatorId} <> ${table.recipientId}`,
    ),
    check(
      "tmc_transfer_requests_comment_check",
      sql`${table.comment} IS NULL OR btrim(${table.comment}) <> ''`,
    ),
    check(
      "tmc_transfer_requests_state_check",
      sql`(
            ${table.status} = 'pending'
            AND ${table.closedAt} IS NULL
            AND ${table.closedBy} IS NULL
            AND ${table.isAdministrativeDecision} = false
            AND ${table.administrativeReason} IS NULL
          ) OR (
            ${table.status} <> 'pending'
            AND ${table.closedAt} IS NOT NULL
            AND ${table.closedBy} IS NOT NULL
            AND (
              (
                ${table.isAdministrativeDecision} = true
                AND ${table.administrativeReason} IS NOT NULL
                AND btrim(${table.administrativeReason}) <> ''
              ) OR (
                ${table.isAdministrativeDecision} = false
                AND ${table.administrativeReason} IS NULL
              )
            )
          )`,
    ),
    check(
      "tmc_transfer_requests_time_check",
      sql`${table.expiresAt} > ${table.createdAt}
          AND (${table.closedAt} IS NULL OR ${table.closedAt} >= ${table.createdAt})`,
    ),
    check("tmc_transfer_requests_version_check", sql`${table.version} > 0`),
    index("tmc_transfer_requests_status_expires_idx").on(
      table.status,
      table.expiresAt,
    ),
    index("tmc_transfer_requests_recipient_status_created_idx").on(
      table.recipientId,
      table.status,
      table.createdAt,
    ),
    index("tmc_transfer_requests_initiator_created_idx").on(
      table.initiatorId,
      table.createdAt,
    ),
  ],
);

export const tmcTransferRequestItemsTable = inventorySchema.table(
  "tmc_transfer_request_items",
  {
    id: uuid().primaryKey(),
    requestId: uuid()
      .notNull()
      .references(() => tmcTransferRequestsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    responsibilityPeriodIdAtRequest: uuid(),
    currentResponsibleIdAtRequest: uuid()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    requestedQuantity: integer(),
    sourceLocalGroupId: uuid().references(() => localItemGroupsTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    sourceVersion: integer(),
    result: tmcTransferItemResultEnum().notNull().default("pending"),
    invalidReason: varchar({ length: 1000 }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    decidedAt: timestamp({ withTimezone: true, mode: "date" }),
    decidedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    version: integer().notNull().default(1),
  },
  (table) => [
    foreignKey({
      name: "tmc_transfer_request_items_period_snapshot_fk",
      columns: [
        table.responsibilityPeriodIdAtRequest,
        table.itemId,
        table.currentResponsibleIdAtRequest,
      ],
      foreignColumns: [
        responsibilityPeriodsTable.id,
        responsibilityPeriodsTable.itemId,
        responsibilityPeriodsTable.responsibleUserId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    check(
      "tmc_transfer_request_items_responsibility_snapshot_check",
      sql`(${table.responsibilityPeriodIdAtRequest} IS NULL) = (${table.currentResponsibleIdAtRequest} IS NULL)`,
    ),
    check(
      "tmc_transfer_request_items_quantity_transfer_check",
      sql`(
        (${table.requestedQuantity} IS NULL AND ${table.sourceLocalGroupId} IS NULL AND ${table.sourceVersion} IS NULL)
        OR
        (${table.requestedQuantity} > 0 AND ${table.sourceVersion} > 0)
      )`,
    ),
    check(
      "tmc_transfer_request_items_state_check",
      sql`(
            ${table.result} = 'pending'
            AND ${table.decidedAt} IS NULL
            AND ${table.decidedBy} IS NULL
            AND ${table.invalidReason} IS NULL
          ) OR (
            ${table.result} <> 'pending'
            AND ${table.decidedAt} IS NOT NULL
            AND ${table.decidedBy} IS NOT NULL
            AND (
              (
                ${table.result} = 'invalidated'
                AND ${table.invalidReason} IS NOT NULL
                AND btrim(${table.invalidReason}) <> ''
              ) OR (
                ${table.result} <> 'invalidated'
                AND ${table.invalidReason} IS NULL
              )
            )
          )`,
    ),
    check(
      "tmc_transfer_request_items_time_check",
      sql`${table.decidedAt} IS NULL OR ${table.decidedAt} >= ${table.createdAt}`,
    ),
    check(
      "tmc_transfer_request_items_version_check",
      sql`${table.version} > 0`,
    ),
    unique("tmc_transfer_request_items_request_item_unique").on(
      table.requestId,
      table.itemId,
    ),
    uniqueIndex("tmc_transfer_request_items_pending_item_unique")
      .on(table.itemId)
      .where(sql`${table.result} = 'pending'`),
    index("tmc_transfer_request_items_request_result_idx").on(
      table.requestId,
      table.result,
    ),
    index("tmc_transfer_request_items_item_result_idx").on(
      table.itemId,
      table.result,
    ),
  ],
);

export const inspectionRoomsTable = inventorySchema.table(
  "inspection_rooms",
  {
    id: uuid().primaryKey(),
    inspectionId: uuid()
      .notNull()
      .references(() => inspectionsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    buildingId: uuid()
      .notNull()
      .references(() => buildingsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    roomId: uuid().notNull(),
    buildingNameSnapshot: varchar({ length: 120 }).notNull(),
    buildingAddressSnapshot: varchar({ length: 300 }).notNull(),
    roomDesignationSnapshot: varchar({ length: 80 }).notNull(),
    roomFloorNumberSnapshot: integer().notNull(),
    roomFloorLabelSnapshot: varchar({ length: 40 }),
    addedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    addedBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    inspectedAt: timestamp({ withTimezone: true, mode: "date" }),
    inspectedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
  },
  (table) => [
    foreignKey({
      name: "inspection_rooms_room_building_fk",
      columns: [table.roomId, table.buildingId],
      foreignColumns: [roomsTable.id, roomsTable.buildingId],
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    check(
      "inspection_rooms_snapshot_check",
      sql`btrim(${table.buildingNameSnapshot}) <> ''
          AND btrim(${table.buildingAddressSnapshot}) <> ''
          AND btrim(${table.roomDesignationSnapshot}) <> ''
          AND ${table.roomFloorNumberSnapshot} BETWEEN -5 AND 200
          AND (
            ${table.roomFloorLabelSnapshot} IS NULL
            OR btrim(${table.roomFloorLabelSnapshot}) <> ''
          )`,
    ),
    check(
      "inspection_rooms_inspected_state_check",
      sql`(${table.inspectedAt} IS NULL) = (${table.inspectedBy} IS NULL)`,
    ),
    unique("inspection_rooms_inspection_room_unique").on(
      table.inspectionId,
      table.roomId,
    ),
    unique("inspection_rooms_id_inspection_unique").on(
      table.id,
      table.inspectionId,
    ),
    unique("inspection_rooms_id_room_unique").on(
      table.id,
      table.roomId,
    ),
    index("inspection_rooms_inspection_idx").on(table.inspectionId),
    index("inspection_rooms_room_idx").on(table.roomId),
    index("inspection_rooms_building_idx").on(table.buildingId),
    index("inspection_rooms_added_by_idx").on(table.addedBy),
  ],
);

export const inspectionRoomItemsTable = inventorySchema.table(
  "inspection_room_items",
  {
    inspectionRoomId: uuid().notNull(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    registryRoomId: uuid().notNull(),
    responsibleUserId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    itemNameSnapshot: varchar({ length: 160 }).notNull(),
    inventoryNumberKindSnapshot: inventoryNumberKindEnum().notNull(),
    inventoryNumberSnapshot: varchar({ length: 64 }).notNull(),
    buildingNameSnapshot: varchar({ length: 120 }).notNull(),
    roomDesignationSnapshot: varchar({ length: 80 }).notNull(),
    capturedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "inspection_room_items_room_context_fk",
      columns: [table.inspectionRoomId, table.registryRoomId],
      foreignColumns: [inspectionRoomsTable.id, inspectionRoomsTable.roomId],
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    primaryKey({
      name: "inspection_room_items_pk",
      columns: [table.inspectionRoomId, table.itemId],
    }),
    check(
      "inspection_room_items_snapshot_check",
      sql`btrim(${table.itemNameSnapshot}) <> ''
          AND btrim(${table.inventoryNumberSnapshot}) <> ''
          AND btrim(${table.buildingNameSnapshot}) <> ''
          AND btrim(${table.roomDesignationSnapshot}) <> ''`,
    ),
    index("inspection_room_items_item_idx").on(table.itemId),
    index("inspection_room_items_registry_room_idx").on(
      table.registryRoomId,
    ),
    index("inspection_room_items_responsible_user_idx").on(
      table.responsibleUserId,
    ),
  ],
);

export const itemResultsTable = inventorySchema.table(
  "item_results",
  {
    id: uuid().primaryKey(),
    inspectionId: uuid().notNull(),
    inspectionRoomId: uuid().notNull(),
    itemId: uuid()
      .notNull()
      .references(() => itemsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    registryRoomIdAtScan: uuid()
      .notNull()
      .references(() => roomsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    responsibleIdAtScan: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    decisionRecipientKindAtScan: decisionRecipientKindEnum().notNull(),
    itemNameSnapshot: varchar({ length: 160 }).notNull(),
    inventoryNumberKindSnapshot: inventoryNumberKindEnum().notNull(),
    inventoryNumberSnapshot: varchar({ length: 64 }).notNull(),
    buildingNameSnapshot: varchar({ length: 120 }).notNull(),
    roomDesignationSnapshot: varchar({ length: 80 }).notNull(),
    isNewItem: boolean().notNull().default(false),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "item_results_inspection_room_context_fk",
      columns: [table.inspectionRoomId, table.inspectionId],
      foreignColumns: [
        inspectionRoomsTable.id,
        inspectionRoomsTable.inspectionId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    check(
      "item_results_snapshot_check",
      sql`btrim(${table.itemNameSnapshot}) <> ''
          AND btrim(${table.inventoryNumberSnapshot}) <> ''
          AND btrim(${table.buildingNameSnapshot}) <> ''
          AND btrim(${table.roomDesignationSnapshot}) <> ''`,
    ),
    check(
      "item_results_recipient_snapshot_check",
      sql`(
            ${table.decisionRecipientKindAtScan} = 'user'
            AND ${table.responsibleIdAtScan} IS NOT NULL
          ) OR (
            ${table.decisionRecipientKindAtScan} = 'admin_queue'
            AND ${table.responsibleIdAtScan} IS NULL
          )`,
    ),
    unique("item_results_id_inspection_room_unique").on(
      table.id,
      table.inspectionRoomId,
    ),
    unique("item_results_id_recipient_kind_unique").on(
      table.id,
      table.decisionRecipientKindAtScan,
    ),
    unique("item_results_id_responsible_unique").on(
      table.id,
      table.responsibleIdAtScan,
    ),
    index("item_results_inspection_idx").on(table.inspectionId),
    index("item_results_inspection_room_idx").on(table.inspectionRoomId),
    index("item_results_item_idx").on(table.itemId),
    index("item_results_responsible_at_scan_idx").on(
      table.responsibleIdAtScan,
    ),
    index("item_results_registry_room_idx").on(
      table.registryRoomIdAtScan,
    ),
    uniqueIndex("item_results_inspection_item_unique").on(
      table.inspectionId,
      table.itemId,
    ),
  ],
);

export const itemResultRevisionsTable = inventorySchema.table(
  "item_result_revisions",
  {
    resultId: uuid().notNull(),
    revisionNumber: integer().notNull(),
    result: itemResultValueEnum().notNull(),
    inspectionRoomId: uuid().notNull(),
    observedRoomId: uuid()
      .notNull(),
    comment: varchar({ length: 1000 }),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    administrativeReason: varchar({ length: 1000 }),
  },
  (table) => [
    foreignKey({
      name: "item_result_revisions_result_context_fk",
      columns: [table.resultId, table.inspectionRoomId],
      foreignColumns: [
        itemResultsTable.id,
        itemResultsTable.inspectionRoomId,
      ],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    foreignKey({
      name: "item_result_revisions_observed_room_context_fk",
      columns: [table.inspectionRoomId, table.observedRoomId],
      foreignColumns: [inspectionRoomsTable.id, inspectionRoomsTable.roomId],
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    primaryKey({
      name: "item_result_revisions_pk",
      columns: [table.resultId, table.revisionNumber],
    }),
    check(
      "item_result_revisions_number_check",
      sql`${table.revisionNumber} > 0`,
    ),
    check(
      "item_result_revisions_comment_check",
      sql`${table.comment} IS NULL OR btrim(${table.comment}) <> ''`,
    ),
    index("item_result_revisions_observed_room_idx").on(
      table.inspectionRoomId,
      table.observedRoomId,
    ),
    index("item_result_revisions_created_by_idx").on(table.createdBy),
  ],
);

export const deviationDecisionsTable = inventorySchema.table(
  "deviation_decisions",
  {
    id: uuid().primaryKey(),
    resultId: uuid().notNull(),
    resultRevisionNumber: integer().notNull(),
    previousDecisionId: uuid(),
    recipientKind: decisionRecipientKindEnum().notNull(),
    recipientId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    status: decisionStatusEnum().notNull().default("pending"),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    createdBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    actedAt: timestamp({ withTimezone: true, mode: "date" }),
    actedBy: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    comment: varchar({ length: 1000 }),
    resolution: decisionResolutionEnum(),
    administrativeReason: varchar({ length: 1000 }),
    version: integer().notNull().default(1),
  },
  (table) => [
    foreignKey({
      name: "deviation_decisions_result_revision_fk",
      columns: [table.resultId, table.resultRevisionNumber],
      foreignColumns: [
        itemResultRevisionsTable.resultId,
        itemResultRevisionsTable.revisionNumber,
      ],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    foreignKey({
      name: "deviation_decisions_previous_result_fk",
      columns: [table.previousDecisionId, table.resultId],
      foreignColumns: [table.id, table.resultId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    foreignKey({
      name: "deviation_decisions_recipient_kind_snapshot_fk",
      columns: [table.resultId, table.recipientKind],
      foreignColumns: [
        itemResultsTable.id,
        itemResultsTable.decisionRecipientKindAtScan,
      ],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    foreignKey({
      name: "deviation_decisions_recipient_user_snapshot_fk",
      columns: [table.resultId, table.recipientId],
      foreignColumns: [
        itemResultsTable.id,
        itemResultsTable.responsibleIdAtScan,
      ],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    check(
      "deviation_decisions_recipient_check",
      sql`(${table.recipientKind} = 'user' AND ${table.recipientId} IS NOT NULL)
          OR (${table.recipientKind} = 'admin_queue' AND ${table.recipientId} IS NULL)`,
    ),
    check(
      "deviation_decisions_state_check",
      sql`(
            ${table.status} = 'pending'
            AND ${table.actedAt} IS NULL
            AND ${table.actedBy} IS NULL
            AND ${table.resolution} IS NULL
          ) OR (
            ${table.status} <> 'pending'
            AND ${table.actedAt} IS NOT NULL
            AND ${table.actedBy} IS NOT NULL
          )`,
    ),
    check(
      "deviation_decisions_resolution_check",
      sql`(${table.status} = 'resolved_by_admin') = (${table.resolution} IS NOT NULL)`,
    ),
    check(
      "deviation_decisions_recipient_actor_check",
      sql`${table.status} NOT IN ('confirmed', 'disputed')
          OR (
            ${table.recipientKind} = 'user'
            AND ${table.actedBy} = ${table.recipientId}
          )`,
    ),
    check(
      "deviation_decisions_dispute_comment_check",
      sql`${table.status} <> 'disputed'
          OR (
            ${table.comment} IS NOT NULL
            AND btrim(${table.comment}) <> ''
          )`,
    ),
    check(
      "deviation_decisions_administrative_reason_scope_check",
      sql`(
            ${table.status} = 'resolved_by_admin'
            AND ${table.administrativeReason} IS NOT NULL
            AND btrim(${table.administrativeReason}) <> ''
          ) OR (
            ${table.status} <> 'resolved_by_admin'
            AND ${table.administrativeReason} IS NULL
          )`,
    ),
    check(
      "deviation_decisions_comment_check",
      sql`${table.comment} IS NULL OR btrim(${table.comment}) <> ''`,
    ),
    check(
      "deviation_decisions_previous_not_self_check",
      sql`${table.previousDecisionId} IS NULL OR ${table.previousDecisionId} <> ${table.id}`,
    ),
    check("deviation_decisions_version_check", sql`${table.version} > 0`),
    uniqueIndex("deviation_decisions_pending_result_unique")
      .on(table.resultId)
      .where(sql`${table.status} = 'pending'`),
    unique("deviation_decisions_id_result_unique").on(
      table.id,
      table.resultId,
    ),
    index("deviation_decisions_recipient_status_idx").on(
      table.recipientId,
      table.status,
    ),
    index("deviation_decisions_result_status_idx").on(
      table.resultId,
      table.resultRevisionNumber,
      table.status,
    ),
    index("deviation_decisions_status_created_at_idx").on(
      table.status,
      table.createdAt,
    ),
    index("deviation_decisions_previous_idx").on(table.previousDecisionId),
    index("deviation_decisions_created_by_idx").on(table.createdBy),
  ],
);

export const photosTable = inventorySchema.table(
  "photos",
  {
    id: uuid().primaryKey(),
    purpose: photoPurposeEnum().notNull(),
    status: photoStatusEnum().notNull().default("reserved"),
    uploadedBy: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    originalObjectKey: varchar({ length: 1024 }).notNull(),
    previewObjectKey: varchar({ length: 1024 }),
    trustedMimeType: varchar({ length: 32 }),
    byteSize: integer(),
    width: integer(),
    height: integer(),
    checksumSha256: varchar({ length: 64 }),
    binaryData: binaryData("binary_data"),
    reservedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    attachedAt: timestamp({ withTimezone: true, mode: "date" }),
    supersededAt: timestamp({ withTimezone: true, mode: "date" }),
    removedAt: timestamp({ withTimezone: true, mode: "date" }),
    binaryDeletedAt: timestamp({ withTimezone: true, mode: "date" }),
    itemId: uuid().references(() => itemsTable.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    resultId: uuid(),
    resultRevisionNumber: integer(),
    decisionId: uuid().references(() => deviationDecisionsTable.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    version: integer().notNull().default(1),
  },
  (table) => [
    foreignKey({
      name: "photos_result_revision_fk",
      columns: [table.resultId, table.resultRevisionNumber],
      foreignColumns: [
        itemResultRevisionsTable.resultId,
        itemResultRevisionsTable.revisionNumber,
      ],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    check(
      "photos_object_keys_check",
      sql`btrim(${table.originalObjectKey}) <> ''
          AND (
            ${table.previewObjectKey} IS NULL
            OR btrim(${table.previewObjectKey}) <> ''
          )`,
    ),
    check(
      "photos_media_type_check",
      sql`${table.trustedMimeType} IS NULL
          OR ${table.trustedMimeType} IN ('image/jpeg', 'image/png', 'image/webp')`,
    ),
    check(
      "photos_size_check",
      sql`${table.byteSize} IS NULL
          OR ${table.byteSize} BETWEEN 1 AND 10485760`,
    ),
    check(
      "photos_dimensions_check",
      sql`(
            ${table.width} IS NULL
            AND ${table.height} IS NULL
          ) OR (
            ${table.width} IS NOT NULL
            AND ${table.height} IS NOT NULL
            AND ${table.width} BETWEEN 1 AND 8192
            AND ${table.height} BETWEEN 1 AND 8192
            AND ${table.width}::bigint * ${table.height}::bigint <= 20000000
          )`,
    ),
    check(
      "photos_checksum_check",
      sql`${table.checksumSha256} IS NULL
          OR ${table.checksumSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "photos_expiration_check",
      sql`${table.expiresAt} > ${table.reservedAt}`,
    ),
    check(
      "photos_parent_check",
      sql`(
            ${table.status} IN ('reserved', 'expired')
            AND ${table.itemId} IS NULL
            AND ${table.resultId} IS NULL
            AND ${table.resultRevisionNumber} IS NULL
            AND ${table.decisionId} IS NULL
          ) OR (
            ${table.status} NOT IN ('reserved', 'expired')
            AND (
              (
                  ${table.purpose}::text IN ('item', 'service_request', 'decommissioned_usage', 'asset_loss_receipt')
                AND ${table.itemId} IS NOT NULL
                AND ${table.resultId} IS NULL
                AND ${table.resultRevisionNumber} IS NULL
                AND ${table.decisionId} IS NULL
              ) OR (
                ${table.purpose} = 'inspection_result'
                AND ${table.itemId} IS NULL
                AND ${table.resultId} IS NOT NULL
                AND ${table.resultRevisionNumber} IS NOT NULL
                AND ${table.decisionId} IS NULL
              ) OR (
                ${table.purpose} = 'decision_dispute'
                AND ${table.itemId} IS NULL
                AND ${table.resultId} IS NULL
                AND ${table.resultRevisionNumber} IS NULL
                AND ${table.decisionId} IS NOT NULL
              )
            )
          )`,
    ),
    check(
      "photos_attached_metadata_check",
      sql`${table.status} IN ('reserved', 'expired')
          OR (
            ${table.previewObjectKey} IS NOT NULL
            AND ${table.trustedMimeType} IS NOT NULL
            AND ${table.byteSize} IS NOT NULL
            AND ${table.width} IS NOT NULL
            AND ${table.height} IS NOT NULL
            AND ${table.checksumSha256} IS NOT NULL
          )`,
    ),
    check(
      "photos_lifecycle_check",
      sql`(
            ${table.status} = 'reserved'
            AND ${table.attachedAt} IS NULL
            AND ${table.supersededAt} IS NULL
            AND ${table.removedAt} IS NULL
            AND ${table.binaryDeletedAt} IS NULL
          ) OR (
            ${table.status} = 'expired'
            AND ${table.attachedAt} IS NULL
            AND ${table.supersededAt} IS NULL
            AND ${table.removedAt} IS NULL
          ) OR (
            ${table.status} = 'attached'
            AND ${table.attachedAt} IS NOT NULL
            AND ${table.supersededAt} IS NULL
            AND ${table.removedAt} IS NULL
            AND ${table.binaryDeletedAt} IS NULL
          ) OR (
            ${table.status} = 'superseded'
            AND ${table.attachedAt} IS NOT NULL
            AND ${table.supersededAt} IS NOT NULL
            AND ${table.removedAt} IS NULL
            AND ${table.binaryDeletedAt} IS NULL
          ) OR (
            ${table.status} = 'removed'
            AND ${table.attachedAt} IS NOT NULL
            AND ${table.supersededAt} IS NULL
            AND ${table.removedAt} IS NOT NULL
            AND ${table.binaryDeletedAt} IS NULL
          ) OR (
            ${table.status} = 'purged'
            AND ${table.attachedAt} IS NOT NULL
            AND ${table.binaryDeletedAt} IS NOT NULL
            AND num_nonnulls(${table.supersededAt}, ${table.removedAt}) = 1
          )`,
    ),
    check(
      "photos_time_order_check",
      sql`(
            ${table.attachedAt} IS NULL
            OR (
              ${table.attachedAt} >= ${table.reservedAt}
              AND ${table.attachedAt} <= ${table.expiresAt}
            )
          )
          AND (
            ${table.supersededAt} IS NULL
            OR (
              ${table.attachedAt} IS NOT NULL
              AND ${table.supersededAt} >= ${table.attachedAt}
            )
          )
          AND (
            ${table.removedAt} IS NULL
            OR (
              ${table.attachedAt} IS NOT NULL
              AND ${table.removedAt} >= ${table.attachedAt}
            )
          )
          AND (
            ${table.binaryDeletedAt} IS NULL
            OR ${table.binaryDeletedAt} >= coalesce(
              ${table.supersededAt},
              ${table.removedAt},
              ${table.attachedAt},
              ${table.expiresAt}
            )
          )`,
    ),
    check("photos_version_check", sql`${table.version} > 0`),
    index("photos_expiry_status_idx").on(table.status, table.expiresAt),
    index("photos_item_status_idx").on(table.itemId, table.status),
    index("photos_result_status_idx").on(
      table.resultId,
      table.resultRevisionNumber,
      table.status,
    ),
    index("photos_decision_status_idx").on(table.decisionId, table.status),
    index("photos_uploaded_by_status_idx").on(
      table.uploadedBy,
      table.status,
    ),
  ],
);

export const notificationMailboxesTable = inventorySchema.table(
  "notification_mailboxes",
  {
    id: uuid().primaryKey(),
    kind: notificationMailboxKindEnum().notNull(),
    userId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    nextSequence: bigint({ mode: "bigint" })
      .notNull()
      .default(sql`1`),
  },
  (table) => [
    check(
      "notification_mailboxes_owner_check",
      sql`(${table.kind} = 'direct_user' AND ${table.userId} IS NOT NULL)
          OR (${table.kind} = 'admin_queue' AND ${table.userId} IS NULL)`,
    ),
    check(
      "notification_mailboxes_sequence_check",
      sql`${table.nextSequence} > 0`,
    ),
    uniqueIndex("notification_mailboxes_direct_user_unique")
      .on(table.userId)
      .where(sql`${table.kind} = 'direct_user'`),
    uniqueIndex("notification_mailboxes_admin_queue_unique")
      .on(table.kind)
      .where(sql`${table.kind} = 'admin_queue'`),
  ],
);

export const notificationEventsTable = inventorySchema.table(
  "notification_events",
  {
    id: uuid().primaryKey(),
    domainEventId: uuid().notNull(),
    type: notificationEventTypeEnum().notNull(),
    actorId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    subjectKind: notificationSubjectKindEnum().notNull(),
    subjectId: uuid().notNull(),
    subjectRevision: integer().notNull(),
    audienceKind: notificationAudienceKindEnum().notNull(),
    safePayload: jsonb().$type<Record<string, unknown>>().notNull(),
    occurredAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    adminQueueSequence: bigint({ mode: "bigint" }),
  },
  (table) => [
    check(
      "notification_events_subject_revision_check",
      sql`${table.subjectRevision} > 0`,
    ),
    check(
      "notification_events_audience_sequence_check",
      sql`(
            ${table.audienceKind} = 'direct_user'
            AND ${table.adminQueueSequence} IS NULL
          ) OR (
            ${table.audienceKind} = 'admin_queue'
            AND ${table.adminQueueSequence} IS NOT NULL
            AND ${table.adminQueueSequence} > 0
          )`,
    ),
    uniqueIndex("notification_events_domain_identity_unique").on(
      table.domainEventId,
      table.type,
      table.subjectKind,
      table.subjectId,
      table.subjectRevision,
      table.audienceKind,
    ),
    index("notification_events_feed_idx").on(
      table.occurredAt,
      table.id,
    ),
    index("notification_events_admin_queue_idx").on(
      table.audienceKind,
      table.adminQueueSequence,
    ),
    uniqueIndex("notification_events_admin_queue_sequence_unique")
      .on(table.adminQueueSequence)
      .where(sql`${table.audienceKind} = 'admin_queue'`),
    index("notification_events_actor_idx").on(table.actorId),
  ],
);

export const tmcOperationNotificationsTable = inventorySchema.table(
  "tmc_operation_notifications",
  {
    notificationEventId: uuid()
      .notNull()
      .references(() => notificationEventsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    requestId: uuid()
      .notNull()
      .references(() => tmcTransferRequestsTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    itemId: uuid().references(() => itemsTable.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "tmc_operation_notifications_pk",
      columns: [table.notificationEventId],
    }),
    index("tmc_operation_notifications_request_idx").on(table.requestId),
    index("tmc_operation_notifications_item_idx").on(table.itemId),
  ],
);

export const notificationDeliveriesTable = inventorySchema.table(
  "notification_deliveries",
  {
    eventId: uuid()
      .notNull()
      .references(() => notificationEventsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    recipientId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    mailboxSequence: bigint({ mode: "bigint" }).notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    readAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    primaryKey({
      name: "notification_deliveries_pk",
      columns: [table.eventId, table.recipientId],
    }),
    check(
      "notification_deliveries_sequence_check",
      sql`${table.mailboxSequence} > 0`,
    ),
    uniqueIndex("notification_deliveries_recipient_sequence_unique").on(
      table.recipientId,
      table.mailboxSequence,
    ),
    index("notification_deliveries_recipient_feed_idx").on(
      table.recipientId,
      table.createdAt,
      table.eventId,
    ),
  ],
);

export const notificationReceiptsTable = inventorySchema.table(
  "notification_receipts",
  {
    eventId: uuid()
      .notNull()
      .references(() => notificationEventsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    userId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    readAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "notification_receipts_pk",
      columns: [table.eventId, table.userId],
    }),
    index("notification_receipts_user_read_idx").on(
      table.userId,
      table.readAt,
    ),
  ],
);

export const webPushSubscriptionsTable = inventorySchema.table(
  "web_push_subscriptions",
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    endpoint: text().notNull(),
    p256dh: varchar({ length: 255 }).notNull(),
    auth: varchar({ length: 255 }).notNull(),
    expirationTime: timestamp({ withTimezone: true, mode: "date" }),
    userAgent: varchar({ length: 500 }),
    language: varchar({ length: 2 }).notNull().default("ru"),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "web_push_subscriptions_language_check",
      sql`${table.language} in ('ru', 'kk', 'en')`,
    ),
    uniqueIndex("web_push_subscriptions_endpoint_unique").on(table.endpoint),
    index("web_push_subscriptions_user_updated_idx").on(
      table.userId,
      table.updatedAt,
    ),
  ],
);

export const tmcWebPushOutboxTable = inventorySchema.table(
  "tmc_web_push_outbox",
  {
    notificationEventId: uuid()
      .primaryKey()
      .references(() => notificationEventsTable.id, { onDelete: "cascade" }),
    availableAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    attempts: integer().notNull().default(0),
    lockedBy: uuid(),
    lockedUntil: timestamp({ withTimezone: true, mode: "date" }),
    processedAt: timestamp({ withTimezone: true, mode: "date" }),
    deadLetteredAt: timestamp({ withTimezone: true, mode: "date" }),
    lastErrorCode: text(),
    createdAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check("tmc_web_push_outbox_attempts_check", sql`${table.attempts} >= 0`),
    check("tmc_web_push_outbox_lock_check", sql`(${table.lockedBy} is null) = (${table.lockedUntil} is null)`),
    index("tmc_web_push_outbox_due_idx")
      .on(table.availableAt, table.notificationEventId)
      .where(sql`${table.processedAt} is null and ${table.deadLetteredAt} is null`),
  ],
);

export const tmcWebPushDeliveryAttemptsTable = inventorySchema.table(
  "tmc_web_push_delivery_attempts",
  {
    notificationEventId: uuid()
      .notNull()
      .references(() => notificationEventsTable.id, { onDelete: "cascade" }),
    subscriptionId: uuid()
      .notNull()
      .references(() => webPushSubscriptionsTable.id, { onDelete: "cascade" }),
    subscriptionUpdatedAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    attempts: integer().notNull().default(0),
    lockedBy: uuid(),
    lockedUntil: timestamp({ withTimezone: true, mode: "date" }),
    deliveredAt: timestamp({ withTimezone: true, mode: "date" }),
    lastErrorCode: text(),
  },
  (table) => [
    primaryKey({
      name: "tmc_web_push_delivery_attempts_pk",
      columns: [table.notificationEventId, table.subscriptionId],
    }),
    check("tmc_web_push_delivery_attempts_count_check", sql`${table.attempts} >= 0`),
    check("tmc_web_push_delivery_attempts_lock_check", sql`(${table.lockedBy} is null) = (${table.lockedUntil} is null)`),
  ],
);

export const auditRecordsTable = inventorySchema.table(
  "audit_records",
  {
    id: uuid().primaryKey(),
    domainEventId: uuid(),
    actorId: uuid().references(() => usersTable.id, {
      onDelete: "restrict",
      onUpdate: "restrict",
    }),
    actorRoleSnapshot: auditActorRoleSnapshotEnum(),
    subjectKind: auditSubjectKindEnum().notNull(),
    subjectId: uuid().notNull(),
    subjectRevision: integer(),
    action: varchar({ length: 80 }).notNull(),
    beforeValues: jsonb().$type<Record<string, unknown>>(),
    afterValues: jsonb().$type<Record<string, unknown>>(),
    reason: varchar({ length: 1000 }),
    isAdministrativeException: boolean().notNull().default(false),
    metadata: jsonb()
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    occurredAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "audit_records_actor_snapshot_check",
      sql`(${table.actorId} IS NULL) = (${table.actorRoleSnapshot} IS NULL)`,
    ),
    check(
      "audit_records_action_check",
      sql`btrim(${table.action}) <> ''`,
    ),
    check(
      "audit_records_snapshot_check",
      sql`${table.beforeValues} IS NOT NULL OR ${table.afterValues} IS NOT NULL`,
    ),
    check(
      "audit_records_subject_revision_check",
      sql`${table.subjectRevision} IS NULL OR ${table.subjectRevision} > 0`,
    ),
    check(
      "audit_records_reason_check",
      sql`(
            ${table.reason} IS NULL
            AND ${table.isAdministrativeException} = false
          ) OR (
            ${table.reason} IS NOT NULL
            AND btrim(${table.reason}) <> ''
          )`,
    ),
    index("audit_records_subject_idx").on(
      table.subjectKind,
      table.subjectId,
      table.occurredAt,
    ),
    index("audit_records_actor_idx").on(table.actorId, table.occurredAt),
    index("audit_records_domain_event_idx").on(table.domainEventId),
  ],
);

export const itemCommentAttachmentsTable = inventorySchema.table(
  "item_comment_attachments",
  {
    id: uuid().primaryKey(),
    commentId: uuid()
      .notNull()
      .references(() => auditRecordsTable.id, {
        onDelete: "cascade",
        onUpdate: "restrict",
      }),
    fileName: varchar({ length: 180 }).notNull(),
    mediaType: varchar({ length: 127 }).notNull(),
    sizeBytes: integer().notNull(),
    binaryData: binaryData("binary_data").notNull(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("item_comment_attachments_comment_unique").on(table.commentId),
    check("item_comment_attachments_file_name_check", sql`btrim(${table.fileName}) <> ''`),
    check("item_comment_attachments_media_type_check", sql`btrim(${table.mediaType}) <> ''`),
    check(
      "item_comment_attachments_size_check",
      sql`${table.sizeBytes} > 0 AND ${table.sizeBytes} <= 2097152 AND octet_length(${table.binaryData}) = ${table.sizeBytes}`,
    ),
  ],
);

export const idempotencyRequestsTable = inventorySchema.table(
  "idempotency_requests",
  {
    id: uuid().primaryKey(),
    actorId: uuid()
      .notNull()
      .references(() => usersTable.id, {
        onDelete: "restrict",
        onUpdate: "restrict",
      }),
    operation: varchar({ length: 80 }).notNull(),
    idempotencyKey: varchar({ length: 128 }).notNull(),
    requestHash: varchar({ length: 64 }).notNull(),
    state: idempotencyStateEnum().notNull().default("processing"),
    responseStatus: integer(),
    responseBody: jsonb().$type<Record<string, unknown>>(),
    resourceId: uuid(),
    createdAt: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    completedAt: timestamp({ withTimezone: true, mode: "date" }),
    expiresAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    check(
      "idempotency_requests_values_check",
      sql`btrim(${table.operation}) <> ''
          AND btrim(${table.idempotencyKey}) <> ''
          AND ${table.requestHash} ~ '^[0-9a-f]{64}$'
          AND ${table.expiresAt} > ${table.createdAt}`,
    ),
    check(
      "idempotency_requests_state_check",
      sql`(
            ${table.state} = 'processing'
            AND ${table.responseStatus} IS NULL
            AND ${table.responseBody} IS NULL
            AND ${table.completedAt} IS NULL
          ) OR (
            ${table.state} = 'completed'
            AND ${table.responseStatus} BETWEEN 100 AND 599
            AND ${table.responseBody} IS NOT NULL
            AND ${table.completedAt} IS NOT NULL
            AND ${table.completedAt} >= ${table.createdAt}
          )`,
    ),
    uniqueIndex("idempotency_requests_actor_operation_key_unique").on(
      table.actorId,
      table.operation,
      table.idempotencyKey,
    ),
    index("idempotency_requests_expiry_idx").on(table.expiresAt),
  ],
);

export const oneCImportBatchesTable = inventorySchema.table(
  "one_c_import_batches",
  {
    id: uuid().primaryKey(),
    requestId: uuid(),
    sourceFilename: text(),
    sourceSha256: varchar({ length: 64 }).notNull(),
    sourceSnapshotAt: timestamp({ withTimezone: true, mode: "date" }),
    receivedCount: integer().notNull(),
    createdCount: integer().notNull(),
    updatedCount: integer().notNull(),
    unchangedCount: integer().notNull(),
    state: varchar({ length: 32 }).notNull().default("received"),
    receivedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    reviewStartedAt: timestamp({ withTimezone: true, mode: "date" }),
    approvedAt: timestamp({ withTimezone: true, mode: "date" }),
    approvedBy: uuid().references(() => usersTable.id, { onDelete: "restrict", onUpdate: "restrict" }),
    publishedAt: timestamp({ withTimezone: true, mode: "date" }),
    publishedBy: uuid().references(() => usersTable.id, { onDelete: "restrict", onUpdate: "restrict" }),
    summary: jsonb().$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    version: integer().notNull().default(1),
  },
  (table) => [
    unique("one_c_import_batches_source_sha256_unique").on(table.sourceSha256),
    check("one_c_import_batches_hash_check", sql`${table.sourceSha256} ~ '^[0-9a-f]{64}$'`),
    check("one_c_import_batches_counts_check", sql`${table.receivedCount} >= 0 AND ${table.createdCount} >= 0 AND ${table.updatedCount} >= 0 AND ${table.unchangedCount} >= 0 AND ${table.createdCount} + ${table.updatedCount} + ${table.unchangedCount} = ${table.receivedCount}`),
    check("one_c_import_batches_state_check", sql`${table.state} in ('received','analyzing','review_required','approved','publishing','published','failed','rejected','superseded')`),
    check("one_c_import_batches_version_check", sql`${table.version} > 0`),
    index("one_c_import_batches_state_received_idx").on(table.state, table.receivedAt),
  ],
);

export const oneCImportBatchRowsTable = inventorySchema.table(
  "one_c_import_batch_rows",
  {
    batchId: uuid().notNull().references(() => oneCImportBatchesTable.id, { onDelete: "restrict", onUpdate: "restrict" }),
    externalId: text().notNull(),
    payloadHash: varchar({ length: 64 }).notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    reviewState: varchar({ length: 24 }).notNull().default("pending"),
    proposedAction: varchar({ length: 24 }).notNull().default("manual_review"),
    matchedItemId: uuid().references(() => itemsTable.id, { onDelete: "set null", onUpdate: "restrict" }),
    matchMethod: varchar({ length: 48 }),
    issues: jsonb().$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    decision: jsonb().$type<Record<string, unknown>>(),
    decidedBy: uuid().references(() => usersTable.id, { onDelete: "restrict", onUpdate: "restrict" }),
    decidedAt: timestamp({ withTimezone: true, mode: "date" }),
    publishedItemId: uuid().references(() => itemsTable.id, { onDelete: "set null", onUpdate: "restrict" }),
    publishedAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    primaryKey({ name: "one_c_import_batch_rows_pk", columns: [table.batchId, table.externalId] }),
    check("one_c_import_batch_rows_hash_check", sql`${table.payloadHash} ~ '^[0-9a-f]{64}$'`),
    check("one_c_import_batch_rows_review_state_check", sql`${table.reviewState} in ('pending','ready','matched','conflict','blocked','excluded','approved','published','failed')`),
    check("one_c_import_batch_rows_action_check", sql`${table.proposedAction} in ('create','link','update','exclude','manual_review','no_change')`),
    check("one_c_import_batch_rows_decision_actor_check", sql`(${table.decision} IS NULL) = (${table.decidedBy} IS NULL) AND (${table.decision} IS NULL) = (${table.decidedAt} IS NULL)`),
    // Keep the publication date after an administrator deletes its item.
    check("one_c_import_batch_rows_publication_check", sql`${table.publishedItemId} IS NULL OR ${table.publishedAt} IS NOT NULL`),
    index("one_c_import_batch_rows_batch_state_action_idx").on(table.batchId, table.reviewState, table.proposedAction),
    index("one_c_import_batch_rows_external_idx").on(table.externalId),
    index("one_c_import_batch_rows_matched_item_idx").on(table.matchedItemId),
    index("one_c_import_batch_rows_published_item_idx").on(table.publishedItemId),
  ],
);

export const materialSnapshotTable = inventorySchema.table("material_snapshots", {
  id: uuid().primaryKey(),
  filename: text().notNull(),
  sha256: varchar({ length: 64 }).notNull().unique(),
  byteSize: integer().notNull(),
  sourceFile: binaryData("source_file").notNull(),
  receivedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  acceptedCount: integer().notNull(),
  skippedCount: integer().notNull(),
}, (table) => [
  check("material_snapshots_counts_check", sql`${table.byteSize} > 0 AND ${table.acceptedCount} >= 0 AND ${table.skippedCount} >= 0 AND octet_length(${table.sourceFile}) = ${table.byteSize}`),
]);

export const materialSnapshotSelectionTable = inventorySchema.table("material_snapshot_selection", {
  id: integer().primaryKey().default(1),
  snapshotId: uuid().notNull().references(() => materialSnapshotTable.id, { onDelete: "restrict" }),
  selectedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  selectedBy: uuid().notNull().references(() => usersTable.id, { onDelete: "restrict" }),
}, (table) => [check("material_snapshot_selection_singleton_check", sql`${table.id} = 1`)]);

export const materialSnapshotRowsTable = inventorySchema.table("material_snapshot_rows", {
  snapshotId: uuid().notNull().references(() => materialSnapshotTable.id, { onDelete: "restrict" }),
  rowNumber: integer().notNull(),
  nomenclature: text().notNull(),
  inventoryNumber: text().notNull(),
  numberKey: text().notNull(),
  endingBalance: text(),
}, (table) => [
  primaryKey({ name: "material_snapshot_rows_pk", columns: [table.snapshotId, table.rowNumber] }),
  index("material_snapshot_rows_number_idx").on(table.snapshotId, table.numberKey),
]);

export const inventorySourceAuditRunsTable = inventorySchema.table("inventory_source_audit_runs", {
  id: uuid().primaryKey(),
  batchId: uuid().notNull().references(() => oneCImportBatchesTable.id, { onDelete: "restrict" }),
  batchVersion: integer().notNull(),
  snapshotId: uuid().references(() => materialSnapshotTable.id, { onDelete: "restrict" }),
  materialSource: jsonb().$type<Record<string, unknown>>(),
  oneCRegistrySha256: varchar({ length: 64 }).notNull(),
  runAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  counts: jsonb().$type<Record<string, number>>().notNull(),
}, (table) => [index("inventory_source_audit_runs_batch_idx").on(table.batchId, table.runAt)]);

export const inventorySourceAuditRowsTable = inventorySchema.table("inventory_source_audit_rows", {
  runId: uuid().notNull().references(() => inventorySourceAuditRunsTable.id, { onDelete: "restrict" }),
  itemId: uuid().notNull(),
  itemName: text().notNull(),
  siteNumber: text().notNull(),
  siteBarcodes: jsonb().$type<{ value: string; kind: "official" | "local" }[]>().notNull().default(sql`'[]'::jsonb`),
  numberKind: text().notNull(),
  itemVersion: integer().notNull(),
  result: varchar({ length: 24 }).notNull(),
  source: varchar({ length: 24 }),
  oneCMatches: jsonb().$type<unknown[]>().notNull(),
  excelMatches: jsonb().$type<unknown[]>().notNull(),
}, (table) => [
  primaryKey({ name: "inventory_source_audit_rows_pk", columns: [table.runId, table.itemId] }),
  index("inventory_source_audit_rows_result_idx").on(table.runId, table.result, table.source),
]);

export const itemOneCLinksTable = inventorySchema.table(
  "item_one_c_links",
  {
    externalId: text().primaryKey(),
    itemId: uuid().notNull().unique().references(() => itemsTable.id, { onDelete: "cascade", onUpdate: "restrict" }),
    sourceCode: text(),
    sourceInventoryNumber: text(),
    linkedBy: uuid().notNull().references(() => usersTable.id, { onDelete: "restrict", onUpdate: "restrict" }),
    linkedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    linkMethod: varchar({ length: 32 }).notNull(),
    lastBatchId: uuid().notNull().references(() => oneCImportBatchesTable.id, { onDelete: "restrict", onUpdate: "restrict" }),
    lastPayloadHash: varchar({ length: 64 }).notNull(),
    accountingStatus: text(),
    accountingResidualValue: numeric({ precision: 14, scale: 2 }),
    sourceDepartment: text(),
    sourceResponsibleName: text(),
    sourceUpdatedAt: timestamp({ withTimezone: true, mode: "date" }),
    version: integer().notNull().default(1),
  },
  (table) => [
    check("item_one_c_links_method_check", sql`${table.linkMethod} in ('manual','inventory_number_confirmed','created_from_one_c')`),
    check("item_one_c_links_hash_check", sql`${table.lastPayloadHash} ~ '^[0-9a-f]{64}$'`),
    check("item_one_c_links_version_check", sql`${table.version} > 0`),
    index("item_one_c_links_last_batch_idx").on(table.lastBatchId),
  ],
);

export const oneCPublicationRunsTable = inventorySchema.table(
  "one_c_publication_runs",
  {
    id: uuid().primaryKey(),
    batchId: uuid().notNull().references(() => oneCImportBatchesTable.id, { onDelete: "restrict", onUpdate: "restrict" }),
    idempotencyKey: text().notNull().unique(),
    state: varchar({ length: 24 }).notNull(),
    requestedBy: uuid().notNull().references(() => usersTable.id, { onDelete: "restrict", onUpdate: "restrict" }),
    startedAt: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true, mode: "date" }),
    createdItems: integer().notNull().default(0),
    linkedItems: integer().notNull().default(0),
    updatedItems: integer().notNull().default(0),
    skippedItems: integer().notNull().default(0),
    failedItems: integer().notNull().default(0),
    errorSummary: jsonb().$type<Record<string, unknown>>(),
  },
  (table) => [
    check("one_c_publication_runs_state_check", sql`${table.state} in ('pending','running','completed','failed')`),
    check("one_c_publication_runs_counts_check", sql`${table.createdItems} >= 0 AND ${table.linkedItems} >= 0 AND ${table.updatedItems} >= 0 AND ${table.skippedItems} >= 0 AND ${table.failedItems} >= 0`),
    index("one_c_publication_runs_batch_state_idx").on(table.batchId, table.state),
  ],
);

export const whatsappSessionLimitsTable = inventorySchema.table(
  "whatsapp_session_limits",
  {
    session: varchar({ length: 80 }).primaryKey(),
    retryAfterAt: timestamp({ withTimezone: true, mode: "date" }),
  },
);

export const whatsappNotificationAttemptsTable = inventorySchema.table(
  "whatsapp_notification_attempts",
  {
    requestId: uuid().notNull().references(() => serviceRequestsTable.id, { onDelete: "cascade" }),
    template: varchar({ length: 80 }).notNull(),
    attemptedAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    sentAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [primaryKey({ columns: [table.requestId, table.template] })],
);

export const whatsappDeliveryAttemptsTable = inventorySchema.table(
  "whatsapp_delivery_attempts",
  {
    session: varchar({ length: 80 }).notNull(),
    ticket: text().notNull(),
    kind: varchar({ length: 80 }).notNull(),
    recipientId: uuid().notNull().references(() => usersTable.id, { onDelete: "cascade" }),
    attemptedAt: timestamp({ withTimezone: true, mode: "date" }).notNull(),
    sentAt: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [primaryKey({ columns: [table.session, table.ticket, table.kind, table.recipientId] })],
);
