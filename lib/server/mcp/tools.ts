import "server-only";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { GET as fixedAssets } from "@/app/api/integrations/1c/assets/registry/route";
import { GET as materials } from "@/app/api/integrations/1c/materials/registry/route";
import { GET as batches } from "@/app/api/integrations/1c/batches/route";
import { GET as inspections } from "@/app/api/inventory/inspections/route";
import { GET as lossCases } from "@/app/api/inventory/loss-cases/route";
import { GET as notifications } from "@/app/api/inventory/notifications/route";
import { GET as barcode } from "@/app/api/inventory/local-barcodes/[id]/route";
import { GET as resolveQr } from "@/app/api/inventory/qr/resolve/route";
import { GET as recipients } from "@/app/api/inventory/transfer-recipient-candidates/route";
import { GET as transferRequests } from "@/app/api/inventory/transfer-requests/route";
import { GET as transfer } from "@/app/api/inventory/transfer-requests/[id]/route";
import { GET as passports } from "@/app/api/room-passports/route";
import { GET as passport } from "@/app/api/room-passports/[id]/route";
import { GET as serviceRequests } from "@/app/api/service-requests/route";
import type { InventoryItemDto } from "@/lib/contracts/inventory-items";
import { PASSPORT_STATUSES, type RoomPassportDto } from "@/lib/contracts/room-passports";
import { ApplicationError } from "@/lib/domain/application-error";
import { getDatabasePool } from "@/lib/db/client";
import { canAccessPath } from "@/lib/security/authorization";
import { hasPermission, type AppPermission } from "@/lib/security/permissions";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/security/session";
import type { CurrentAccount } from "@/lib/application/services/user-service";
import { getApplicationServices } from "@/lib/server/application";
import { InventoryAuditEnrichmentService } from "@/lib/server/inventory-audit-enrichment-service";
import { getRoomBooking } from "@/lib/server/room-booking";
import { authorizationActor } from "@/lib/server/security/request-user";
import { inventoryInstructions } from "./instructions";

const query = z.string().trim().min(1).max(200);
const id = z.uuid();
const page = z.number().int().min(1).max(100000).default(1);
const pageSize = 15;
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const result = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});
const toolFailure = (status: number | string, error: string): CallToolResult => ({
  ...result({ status, error }), isError: true,
});

function run<Result>(handler: () => Promise<Result> | Result) {
  return Promise.resolve().then(handler).then(result, (error: unknown) => {
    if (error instanceof ApplicationError) return toolFailure(error.kind, error.publicCode);
    console.error("inventory_mcp_tool_failed", error instanceof Error ? error.name : "UnknownError");
    return toolFailure(503, "inventory_unavailable");
  });
}

function paginate<T>(values: T[], number: number) {
  return {
    records: values.slice((number - 1) * pageSize, number * pageSize),
    count: values.length, page: number, pageSize,
  };
}

function itemSummary(item: InventoryItemDto, origin: string) {
  return {
    id: item.id, name: item.name, category: item.category, itemSection: item.itemSection,
    inventoryNumber: item.inventoryNumber, inventoryNumberKind: item.inventoryNumberKind,
    condition: item.condition, connectionStatus: item.connectionStatus, itType: item.itType,
    quantity: item.quantity, room: item.room, responsible: item.responsible, status: item.status,
    url: new URL(`/${item.itemSection === "it" ? "it-items" : "items"}/${item.id}`, origin),
  };
}

const normalized = (value: string) => value.toLocaleLowerCase("ru").trim();

function matchesItem(item: InventoryItemDto, value: string, kind: "any" | "name" | "inventory_number" | "one_c_code") {
  const needle = normalized(value);
  if (kind === "name" || kind === "any") {
    const names = [item.name, item.brand, item.model, ...(item.searchNames ?? [])];
    if (names.some((name) => name && normalized(name).includes(needle))) return true;
  }
  if ((kind === "inventory_number" || kind === "any") && normalized(item.inventoryNumber).endsWith(needle)) return true;
  if ((kind === "one_c_code" || kind === "any") && item.oneCCode && normalized(item.oneCCode) === needle) return true;
  return kind === "any" && !!item.searchIdentifiers?.some((value) => normalized(value) === needle);
}

export function createInventoryMcp(account: CurrentAccount, origin: string, requestHeaders: Headers) {
  const server = new McpServer({ name: "yu-inventory", version: "1.0.0" }, { instructions: inventoryInstructions });
  const services = getApplicationServices();
  const actor = authorizationActor(account);
  const permitted = (permission: AppPermission) => hasPermission(account.role, permission);
  const pathAllowed = (path: string) => canAccessPath(account.role, path);
  const itemAccess = permitted("inventory.item.read_all") || permitted("inventory.item.read_assigned");
  const link = (path: string) => new URL(path, origin).href;

  async function read(
    path: string,
    handler: (request: Request) => Promise<Response> | Response,
    params: Record<string, string | number | undefined> = {},
    include?: (payload: unknown) => unknown,
  ): Promise<CallToolResult> {
    try {
      const url = new URL(path, origin);
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
      const headers = new Headers();
      const ipHeader = process.env.TRUSTED_CLIENT_IP_HEADER?.trim();
      const ip = ipHeader && requestHeaders.get(ipHeader);
      if (ipHeader && ip) headers.set(ipHeader, ip);
      headers.set("cookie", `${SESSION_COOKIE_NAME}=${createSessionToken(account, 60, account.sessionVersion)}`);
      const response = await handler(new Request(url, { headers }));
      const payload = await response.json();
      if (!response.ok) return toolFailure(response.status, payload.error ?? "inventory_request_failed");
      return result(include ? include(payload) : payload);
    } catch (error) {
      console.error("inventory_mcp_read_failed", error instanceof Error ? error.name : "UnknownError");
      return toolFailure(503, "inventory_unavailable");
    }
  }

  server.registerTool("whoami", {
    description: "Current YESSENOV ID identity, Inventory role, available sections and tools.",
    inputSchema: {}, annotations: readOnly,
  }, () => result({
    fullName: account.name, role: account.role, profile: pathAllowed("/profile") ? link("/profile") : null,
    sections: ["/items", "/it-items", "/items/decommissioned", "/tmc", "/inventory",
      "/inventory/inspections", "/room-passports", "/analytics", "/integrations/1c",
      "/users", "/settings", "/requests"].filter(pathAllowed).map(link),
    tools: toolNames,
  }));
  const toolNames = ["whoami"];
  function addTool<Shape extends z.ZodRawShape>(
    name: string, description: string, inputSchema: Shape,
    handler: (args: z.infer<z.ZodObject<Shape>>) => Promise<CallToolResult> | CallToolResult,
  ) {
    toolNames.push(name);
    const schema = z.object(inputSchema);
    server.registerTool<z.ZodType, typeof schema>(name, { description, inputSchema: schema, annotations: readOnly }, handler);
  }

  if (itemAccess) {
    addTool("my_inventory", "Items currently assigned to this employee. Results are paginated.", { page }, ({ page }) =>
      run(async () => paginate((await services.items.listOwnItems(actor)).map((item) => itemSummary(item, origin)), page)));
    addTool("search_items", "Search by name, brand, model, full or trailing inventory number, or 1C item code. Use resolve_code for a barcode or QR. Choose inventory, IT equipment or decommissioned records.", {
      search: query, field: z.enum(["any", "name", "inventory_number", "one_c_code"]).default("any"),
      registry: z.enum(["inventory", "it", "decommissioned"]).default("inventory"), page,
    }, ({ search, field, registry, page }) => run(async () => {
      const items = registry === "it" ? await services.items.listItItems(actor)
        : registry === "decommissioned" ? await services.items.listDecommissionedItems(actor)
        : await services.items.listItems(actor);
      return { search, field, registry, ...paginate(
        items.filter((item) => matchesItem(item, search, field)).map((item) => itemSummary(item, origin)), page,
      ) };
    }));
    addTool("item_card", "Read the accessible fields and protected photo links for an item by ID.", { id }, ({ id }) =>
      run(async () => {
        const item = await services.items.findItem(id, actor);
        const { searchIdentifiers, searchNames, ...fields } = item;
        void searchIdentifiers;
        void searchNames;
        const photoLink = (value: string | null | undefined) => value?.startsWith("/api/") ? link(value) : null;
        return {
          ...fields,
          photoUrl: photoLink(item.photoUrl),
          photoUrls: item.photoUrls?.map(photoLink).filter(Boolean),
          servicePhotoUrl: photoLink(item.servicePhotoUrl),
          decommissionedUsage: item.decommissionedUsage && {
            ...item.decommissionedUsage, photoUrl: photoLink(item.decommissionedUsage.photoUrl),
          },
          url: itemSummary(item, origin).url,
        };
      }));
    addTool("item_details", "Read the accessible item history, components, comments, or admin audit.", {
      id, section: z.enum(["history", "components", "comments", "audit"]), page,
    }, ({ id, section, page }) => run(async () => {
      const handlers = {
        history: () => services.items.listOperations(id, actor),
        components: () => services.items.listComponents(id, actor),
        comments: () => services.items.listComments(id, actor),
        audit: () => services.items.listAudit(id, actor),
      };
      return { id, section, ...paginate<unknown>(await handlers[section](), page) };
    }));
  }

  if (permitted("inventory.workspace.read")) {
    addTool("buildings", "Find accessible buildings by name or address.", { search: query.optional(), page }, ({ search, page }) =>
      run(async () => paginate((await services.locations.listBuildings(actor)).filter((building) =>
        !search || normalized(`${building.name} ${building.address}`).includes(normalized(search))), page)));
    addTool("rooms", "Find accessible rooms or apartments in a specific building. Search room designation, microdistrict, house, entrance, or apartment number.", {
      buildingId: id, search: query.optional(), floor: z.number().int().optional(), page,
    }, ({ buildingId, search, floor, page }) => run(async () => paginate((await services.locations.listRooms(buildingId, actor))
      .filter((room) => (floor === undefined || room.floorNumber === floor) && (!search ||
        [room.designation, room.apartment?.microdistrict, room.apartment?.house, room.apartment?.entrance, room.apartment?.number]
          .some((value) => value && normalized(value).includes(normalized(search)))))
      .map((room) => ({ id: room.id, designation: room.designation, floorNumber: room.floorNumber,
        apartment: room.apartment, status: room.status, url: link(`/rooms/${room.id}`) })), page)));
    addTool("room_contents", "Read room contents with the same cabinet access rules as the website. Includes YU Qabyldau link where available.", {
      id, qr: z.string().trim().min(1).max(800).optional(), page,
    }, ({ id, qr, page }) => run(async () => {
      const response = await services.rooms.findByIdWithBooking(id, actor, qr);
      if (response.room.access === "denied") throw new ApplicationError("forbidden", "room_access_denied");
      const booking = await getRoomBooking(response.roomId, response.qrCode);
      const { items, ...room } = response.room;
      return { room, items: paginate(items, page), url: link(`/rooms/${id}`), booking };
    }));
    addTool("resolve_code", "Resolve a scanned barcode, QR token or Inventory QR URL. Finds the accessible building, cabinet, item, or local barcode group. Makes no changes.", {
      value: z.string().trim().min(1).max(800),
    }, ({ value }) => read("/api/inventory/qr/resolve", resolveQr, { value, multiple: 1 }));
  }

  if (pathAllowed("/tmc")) {
    addTool("transfer_history", "List incoming, outgoing and historical TMC requests. Use cursor from the response for the next page.", {
      requestCursor: query.optional(), locationCursor: query.optional(),
      direction: z.enum(["incoming", "outgoing", "all"]).default("all"),
      status: query.optional(),
    }, ({ requestCursor, locationCursor, direction, status }) => read("/api/inventory/transfer-requests", transferRequests, {
      requestCursor, locationCursor, status, limit: pageSize,
      recipientId: direction === "incoming" ? account.userId : undefined,
      initiatorId: direction === "outgoing" ? account.userId : undefined,
    }));
    addTool("transfer_request", "Read a TMC request with participants, item quantities and decisions.", { id }, ({ id }) =>
      read(`/api/inventory/transfer-requests/${id}`, (request) => transfer(request, { params: Promise.resolve({ id }) })));
    addTool("find_recipient", "Find eligible recipients by full name or prefix of a surname.", { search: query }, ({ search }) =>
      read("/api/inventory/transfer-recipient-candidates", recipients, { q: search }));
  }
  if (itemAccess) {
    addTool("local_barcode", "Read a specific local barcode group and its available label links.", { id }, ({ id }) =>
      read(`/api/inventory/local-barcodes/${id}`, (request) => barcode(request, { params: Promise.resolve({ id }) })));
    addTool("service_requests", "List accessible Inventory and dormitory item service requests.", {}, () =>
      read("/api/service-requests", serviceRequests));
    addTool("loss_cases", "List accessible official loss cases and their status.", { cursor: query.optional() }, ({ cursor }) =>
      read("/api/inventory/loss-cases", lossCases, { cursor }));
  }
  if (permitted("inventory.inspection.read_own") || permitted("inventory.inspection.read_all")) {
    addTool("inspections", "List inventory inspections in your scope with their status and progress.", {}, () =>
      read("/api/inventory/inspections", inspections));
    addTool("inspection_rooms", "Read the rooms and progress of a specific accessible inspection.", { id, page }, ({ id, page }) =>
      run(async () => {
        const inspection = (await services.inspections.list(actor)).find((record) => record.id === id);
        if (!inspection) throw new ApplicationError("not_found", "inspection_not_found");
        return { id, ...paginate(inspection.rooms, page) };
      }));
  }
  if (pathAllowed("/room-passports")) {
    addTool("room_passports", "Find accessible room passports by building, floor, room, and workflow status.", {
      building: query.optional(), room: query.optional(), floor: z.number().int().optional(),
      status: z.enum(PASSPORT_STATUSES).optional(), page,
    }, ({ building, room, floor, status, page }) => read("/api/room-passports", passports, {}, (payload) => {
      const entries = (payload as { passports: RoomPassportDto[] }).passports;
      const filtered = entries.filter((entry) => (!building || normalized(entry.buildingName).includes(normalized(building))) &&
        (!room || normalized(entry.designation) === normalized(room)) && (floor === undefined || entry.floorNumber === floor) &&
        (!status || entry.status === status));
      return paginate(filtered.map((entry) => ({
        roomId: entry.roomId, building: entry.buildingName, room: entry.designation, floor: entry.floorNumber,
        status: entry.status, url: link(`/room-passports/${entry.roomId}`),
      })), page);
    }));
    addTool("passport_card", "Read passport information in the scope of your role. Open PDFs through the protected Inventory website links.", { id }, ({ id }) =>
      read(`/api/room-passports/${id}`, (request) => passport(request, { params: Promise.resolve({ id }) }), {}, (payload) => {
        const entry = (payload as { passport: RoomPassportDto }).passport;
        return {
          ...entry, url: link(`/room-passports/${id}`),
          file: entry.file && { ...entry.file, url: link(entry.file.url) },
        };
      }));
  }
  if (permitted("inventory.notification.read")) {
    addTool("notifications", "List your Inventory notifications and their current read status.", {}, () =>
      read("/api/inventory/notifications", notifications));
  }
  if (pathAllowed("/analytics")) {
    addTool("inventory_summary", "Current inventory totals in KZT. Identifies card and physical unit counts for the requested section and filters. Use the Analytics page for historical charts.", {
      registry: z.enum(["inventory", "it"]).default("inventory"), building: query.optional(),
      status: query.optional(), responsible: query.optional(),
      createdFrom: z.iso.date().optional(), createdThrough: z.iso.date().optional(),
    }, (filters) => run(async () => {
      if (filters.createdFrom && filters.createdThrough && filters.createdFrom > filters.createdThrough) {
        throw new ApplicationError("validation", "invalid_date_range");
      }
      const source = filters.registry === "it" ? await services.items.listItItems(actor) : await services.items.listItems(actor);
      const createdFrom = filters.createdFrom ? Date.parse(`${filters.createdFrom}T00:00:00+05:00`) : undefined;
      const createdThrough = filters.createdThrough ? Date.parse(`${filters.createdThrough}T23:59:59.999+05:00`) : undefined;
      const items = source.filter((item) =>
        (createdFrom === undefined || Date.parse(item.createdAt) >= createdFrom) &&
        (createdThrough === undefined || Date.parse(item.createdAt) <= createdThrough) &&
        (!filters.building || normalized(item.room.buildingName) === normalized(filters.building)) &&
        (!filters.status || item.status === filters.status) &&
        (!filters.responsible || normalized(item.responsible?.name ?? "") === normalized(filters.responsible)));
      return {
        filters, asOf: new Date().toISOString(), timeZone: "Asia/Aqtau", count: items.length,
        units: items.reduce((sum, item) => sum + item.quantity, 0),
        valueKzt: items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0),
        url: link("/analytics"),
      };
    }));
  }
  if (pathAllowed("/integrations/1c")) {
    addTool("one_c_registry", "Search the specified 1C source separately. OS means fixed assets, MP means materials. The query is passed as a string to the source registry.", {
      source: z.enum(["OS", "MP"]), search: query, page,
    }, ({ source, search, page }) => source === "OS"
      ? read("/api/integrations/1c/assets/registry", fixedAssets, { search, page, scope: "all" })
      : read("/api/integrations/1c/materials/registry", materials, { search, page }));
    addTool("one_c_source_status", "Read the ingestion and snapshot status of the selected 1C source.", {
      source: z.enum(["OS", "MP"]),
    }, ({ source }) => run(async () => {
      const sql = source === "OS"
        ? "select max(last_seen_at) as received_at, count(*)::int as records from yu_inventory.one_c_fixed_asset_inbox"
        : "select received_at, source_snapshot_at as snapshot_at from yu_inventory.one_c_material_import_batches order by received_at desc, id desc limit 1";
      const { rows: [latest] } = await getDatabasePool().query(sql);
      return { source, latest: latest?.received_at ? latest : null, url: link("/integrations/1c") };
    }));
    addTool("one_c_batches", "List 1C import batches and their reconciliation/publication status.", {}, () =>
      read("/api/integrations/1c/batches", batches));
    addTool("one_c_reconciliation_preview", "Inspect the current 1C proposals for names, prices, and responsibility. Counts cover the entire plan even with an item filter.", {
      scope: z.enum(["inventory", "temporary", "decommissioned"]).default("inventory"),
      itemId: id.optional(), page,
    }, ({ scope, itemId, page }) => run(async () => {
      const service = new InventoryAuditEnrichmentService();
      const plan = scope === "temporary" ? await service.previewTemporary(actor)
        : scope === "decommissioned" ? await service.previewDecommissioned(actor)
        : await service.previewCurrent(actor);
      const url = scope === "decommissioned" ? "/items/decommissioned" : "/integrations/1c";
      return {
        scope, itemId, planCounts: plan.counts, sources: plan.sources,
        ...paginate(itemId ? plan.rows.filter((row) => row.itemId === itemId) : plan.rows, page),
        url: link(url),
      };
    }));
  }
  return server;
}
