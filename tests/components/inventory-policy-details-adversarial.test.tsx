import InventoryItemDetails from "@/components/InventoryItemDetails";
import type { InventoryItemDto } from "@/lib/contracts/inventory-items";
import type { RoomDto } from "@/lib/contracts/inventory-locations";
import type { UserRole } from "@/lib/contracts/users";
import { fireEvent,render,screen,waitFor,within } from "@testing-library/react";
import { afterEach,describe,expect,it,vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/image", () => ({ default: () => <span /> }));
vi.mock("@/components/AppSettingsProvider", () => ({ useAppSettings: () => ({ language: "ru", locale: "ru-RU", t: (key: string) => key }) }));
vi.mock("@/components/InventoryItemQrDialogs", () => ({ default: () => null }));
vi.mock("@/components/InventoryItemArchiveDialog", () => ({ default: () => null }));
vi.mock("@/components/InventoryItemServiceDialog", () => ({ default: () => null }));
vi.mock("@/components/InventoryItemCameraCapture", () => ({ default: () => null }));
vi.mock("@/components/InventoryItemComposition", () => ({ default: () => null }));
vi.mock("@/components/InventoryItemBackLink", () => ({ default: () => null }));
vi.mock("@/components/InventoryItemComments", () => ({ default: () => null }));
vi.mock("@/components/LocalBarcodeDistributionPanel", () => ({ default: () => null }));
vi.mock("@/components/TmcUserPicker", () => ({ default: () => null }));
const ITEM: InventoryItemDto = { id: "10000000-0000-4000-8000-000000000001", name: "Old equipment", description: "Keep", itemSection: "general", itemType: "Старое лабораторное оборудование", category: "Старое лабораторное оборудование", brand: null, model: null, quantity: 1, unitPrice: 5, inventoryNumber: "INV-OLD", inventoryNumberKind: "official", room: { id: "10000000-0000-4000-8000-000000000002", designation: "101", floorNumber: 1, buildingId: "10000000-0000-4000-8000-000000000003", buildingName: "Main" }, status: "active", responsible: { id: "10000000-0000-4000-8000-000000000004", name: "Owner" }, qrCode: null, photoUrl: null, version: 1, createdAt: "2026-10-04T00:00:00Z", updatedAt: "2026-10-04T00:00:00Z", archivedAt: null };
function view(role: UserRole = "warehouse", editing = false, item = ITEM, manageCode = false) { return render(<InventoryItemDetails initialItem={item} canEditContent={role === "admin" || role === "warehouse"} canSendToService={false} requiresServicePhoto={false} canManageCode={manageCode} operations={[]} initialComments={[]} canComment={false} canManageProtected={false} rooms={[]} initialComponents={[]} canManageComponents={false} actorId={ITEM.id} actorRole={role} hideComposition initialEditing={editing} />); }
afterEach(() => vi.unstubAllGlobals());
describe("adversarial legacy category and role repair UI", () => {
  it.each(["general", "it"] as const)("keeps QR controls for %s and shows inventory numbers only for general items", (itemSection) => {
    view("admin", false, { ...ITEM, itemSection, qrCode: "YUQ1:00000000000000000000000000" }, true);
    expect(screen.getByRole("button", { name: "items.createQr" })).toBeTruthy();
    expect(screen.queryAllByText(ITEM.inventoryNumber, { exact: true }).length > 0).toBe(itemSection === "general");
  });
  it("shows the saved 1C code on an administrator's legacy-category card", () => {
    view("admin", false, { ...ITEM, oneCCode: "000014398" });
    expect(screen.getByText("000014398")).not.toBeNull();
    expect(screen.getByText("itemDetails.oneCCode")).not.toBeNull();
  });
  it.each([
    ["Кабина акустическая №2417/0315 от 08.08.2025", "2417/0315"],
    ["стол прист д/ перег.No125/00134 02.04.10 канцелярия", "125/00134"],
    ["Кронштейн стойка черная 1350/15814 от 26.03.24", "1350/15814"],
  ])("shows the same resolved inventory number inside the card: %s", (name, number) => {
    view("warehouse", false, {...ITEM, name, inventoryNumber:"TMP-2026-1234567890", inventoryNumberKind:"temporary"}, true);
    expect(screen.getAllByText(number, {exact:true})).toHaveLength(2);
    expect(screen.queryByText("TMP-2026-1234567890", {exact:true})).toBeNull();
  });
  it("renders the old category and never replaces its text with electronics", () => {
    view(); expect(screen.getAllByText(ITEM.itemType).length).toBeGreaterThan(0); expect(screen.queryByText("common.electronics")).toBeNull();
  });
  it("content editor displays old category as disabled placeholder and submits no category for unrelated edit", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ item: { ...ITEM, name: "Edited", version: 2 } }), { status: 200 })); vi.stubGlobal("fetch", fetch);
    view("warehouse", true); const dialog = screen.getByRole("dialog"); const select = within(dialog).getByLabelText("items.type") as HTMLSelectElement;
    expect(select.selectedOptions[0].text).toBe(ITEM.itemType); expect(select.selectedOptions[0].disabled).toBe(true);
    expect([...select.options].filter(o => !o.disabled).map(o => o.value)).toEqual(["electronics", "electrical_equipment", "furniture", "household_inventory", "components"]);
    fireEvent.change(within(dialog).getByLabelText("items.name"), { target: { value: "Edited" } }); fireEvent.click(within(dialog).getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce()); const body = JSON.parse(fetch.mock.calls[0][1].body); expect(body.name).toBe("Edited"); expect(body).not.toHaveProperty("category");
  });
  it("warehouse repair button sends only status revision and operation", async () => {
    const broken = { ...ITEM, status: "broken" as const }; const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ item: { ...broken, status: "active", version: 2 } }), { status: 200 })); vi.stubGlobal("fetch", fetch);
    view("warehouse", false, broken); fireEvent.click(screen.getByRole("button", { name: "itemDetails.statusActive" })); await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ operation: "change_status", version: 1, status: "active" });
  });
  for (const role of ["employee", "typography"] as const) it(role + " never sees broken repair button", () => {
    view(role, false, { ...ITEM, status: "broken" }); expect(screen.queryByRole("button", { name: "itemDetails.statusActive" })).toBeNull();
  });
  it("the administrator can view and edit the 1C code for electronics", () => {
    view("admin", true, { ...ITEM, itemType: "electronics", category: "electronics", oneCCode: "00003254" });
    expect(screen.getByLabelText(/itemDetails\.oneCCode/)).not.toBeNull();
    expect(screen.getByDisplayValue("00003254")).not.toBeNull();
  });
  for (const role of ["employee", "warehouse", "typography"] as const) it(role + " cannot view a code even if a supplied item mistakenly contains it", () => {
    view(role, role === "warehouse", { ...ITEM, itemType: "electronics", category: "electronics", oneCCode: "00003254" });
    expect(screen.queryByText("itemDetails.oneCCode")).toBeNull();
    expect(screen.queryByLabelText(/itemDetails\.oneCCode/)).toBeNull();
    expect(screen.queryByText("00003254")).toBeNull();
    expect(screen.queryByDisplayValue("00003254")).toBeNull();
  });
  it("warehouse content edits omit the invisible code and do not clear it", async () => {
    const item = { ...ITEM, itemType: "electronics", category: "electronics", oneCCode: "00003254" };
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ item: { ...item, name: "Edited", version: 2 } }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    view("warehouse", true, item);
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("items.name"), { target: { value: "Edited" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).not.toHaveProperty("oneCCode");
  });
});

describe("item photo gallery capacity", () => {
  it("opens the photo dialog and restores the trigger focus after Escape", async () => {
    view("admin", false, { ...ITEM, photoUrl: "/private-photo" });
    const trigger = screen.getByRole("button", { name: "itemDetails.openPhoto" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "itemDetails.photoFullSize" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it.each([4, 9, 10])("shows all %i photos and offers uploads only below ten", (count) => {
    const photoUrls = Array.from({ length: count }, (_, i) => `/photo/${i + 1}`);
    view("admin", false, { ...ITEM, photoUrl: photoUrls[0], photoUrls });
    expect(screen.getByText(`${count} / 10`)).not.toBeNull();
    if (count < 10) expect(screen.getByRole("button", { name: "itemPhotos.add" })).not.toBeNull();
    else expect(screen.queryByRole("button", { name: "itemPhotos.add" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "itemDetails.openPhoto" }));
    const dialog = screen.getByRole("dialog", { name: "itemDetails.photoFullSize" });
    expect(within(dialog).getByRole("button", { name: `items.photo ${count}` })).not.toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: `items.photo ${count}` }));
    expect(within(dialog).getByText(`${count} / ${count}`)).not.toBeNull();
    expect(within(dialog).queryByRole("button", { name: "itemPhotos.add" }) !== null).toBe(count < 10);
  });
});

describe("protected cabinet changes", () => {
  const destination: RoomDto & { buildingName: string } = {
    id: "10000000-0000-4000-8000-000000000005",
    buildingId: "10000000-0000-4000-8000-000000000006",
    buildingName: "Second building",
    designation: "B001",
    floorNumber: 0,
    floorLabel: null,
    qrCode: "qr-room",
    status: "active",
    version: 1,
    createdAt: ITEM.createdAt,
    updatedAt: ITEM.updatedAt,
  };

  function editor(item: InventoryItemDto, rooms: Array<RoomDto & { buildingName: string }>) {
    return (
      <InventoryItemDetails
        initialItem={item}
        canEditContent
        canSendToService={false}
        requiresServicePhoto={false}
        canManageCode
        operations={[]}
        initialComments={[]}
        canComment={false}
        canManageProtected
        rooms={rooms}
        initialComponents={[]}
        canManageComponents={false}
        actorId={ITEM.id}
        actorRole="admin"
        hideComposition
      />
    );
  }

  function openProtectedEditor() {
    fireEvent.click(screen.getByRole("button", { name: "itemDetails.protectedFields" }));
    return within(screen.getByRole("dialog"));
  }

  it("keeps the existing cabinet visible and allows updating another field", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({
      item: { ...ITEM, condition: "damaged", version: 2 },
    }));
    vi.stubGlobal("fetch", fetcher);
    render(editor(ITEM, [destination]));
    const dialog = openProtectedEditor();

    expect((dialog.getByRole("combobox", { name: "itemDetails.room" }) as HTMLInputElement).value).toContain(ITEM.room.designation);
    fireEvent.change(dialog.getByLabelText("item.condition"), { target: { value: "damaged" } });
    fireEvent.click(dialog.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ condition: "damaged", roomId: ITEM.room.id });
  });

  it("only saves an explicitly selected available cabinet", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({
      item: { ...ITEM, room: destination, version: 2 },
    }));
    vi.stubGlobal("fetch", fetcher);
    const { rerender } = render(editor(ITEM, [destination]));
    const dialog = openProtectedEditor();
    const save = dialog.getByRole<HTMLButtonElement>("button", { name: "common.save" });

    fireEvent.change(dialog.getByLabelText("analytics.buildingFilter"), { target: { value: destination.buildingId } });
    fireEvent.change(dialog.getByRole("combobox", { name: "itemDetails.room" }), { target: { value: destination.designation } });
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(fetcher).not.toHaveBeenCalled();

    fireEvent.click(dialog.getByRole("option", { name: /B001/ }));
    expect(save.disabled).toBe(false);

    rerender(editor(ITEM, [{ ...destination, status: "archived" }]));
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(fetcher).not.toHaveBeenCalled();

    rerender(editor(ITEM, [destination]));
    fireEvent.click(save);
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ roomId: destination.id });
  });

  it("restores the item without a destination after a building change", async () => {
    const item = { ...ITEM, status: "decommissioned" as const };
    const fetcher = vi.fn().mockResolvedValue(Response.json({
      item: { ...item, status: "active", version: 2 },
    }));
    vi.stubGlobal("fetch", fetcher);
    render(editor(item, [destination]));
    const dialog = openProtectedEditor();

    fireEvent.change(dialog.getByLabelText("analytics.buildingFilter"), { target: { value: destination.buildingId } });
    fireEvent.change(dialog.getByLabelText("items.status"), { target: { value: "active" } });
    expect(dialog.queryByRole("combobox", { name: "itemDetails.room" })).toBeNull();
    fireEvent.change(dialog.getByLabelText("itemDetails.restoreReason"), { target: { value: "Restored" } });
    fireEvent.click(dialog.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      operation: "restore_decommissioned",
      version: item.version,
      isProject: false,
      reason: "Restored",
    });
  });
});
