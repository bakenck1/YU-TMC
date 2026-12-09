import { fireEvent,render,screen,waitFor,within } from "@testing-library/react";
import { afterEach,describe,expect,it,vi } from "vitest";

import InventoryBuildingsManager from "@/components/InventoryBuildingsManager";
import InventoryInspectionsManager from "@/components/InventoryInspectionsManager";
import InventoryItemCreateForm from "@/components/InventoryItemCreateForm";
import InventoryRoomFormModal from "@/components/InventoryRoomFormModal";
import type {
BuildingDto,
RoomDto,
} from "@/lib/contracts/inventory-locations";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/components/AppSettingsProvider", () => ({
  useAppSettings: () => ({
    language: "ru",
    locale: "ru-RU",
    t: (key: string) => key,
  }),
}));

vi.mock("@/components/PushNotificationControl", () => ({
  default: () => null,
}));

vi.mock("@/components/InventoryItemCameraCapture", () => ({
  default: ({ open, onCapture }: { open: boolean; onCapture: (photo: { imageDataUrl: string; width: number; height: number }) => void }) =>
    open ? (
      <button
        type="button"
        onClick={() => onCapture({ imageDataUrl: "data:image/jpeg;base64,/9j/", width: 1, height: 1 })}
      >
        capture-test-photo
      </button>
    ) : null,
}));

const BUILDING: BuildingDto = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Test building",
  address: "Campus",
  qrCode: "YUQ1:BUILDING",
  roomCount: 0,
  status: "active",
  version: 1,
  createdAt: "2026-08-25T00:00:00.000Z",
  updatedAt: "2026-08-25T00:00:00.000Z",
};

const ROOM: RoomDto = {
  id: "22222222-2222-4222-8222-222222222222",
  buildingId: BUILDING.id,
  designation: "101",
  floorNumber: 1,
  floorLabel: null,
  primaryResponsible: null,
  qrCode: "YUQ1:ROOM",
  status: "active",
  version: 1,
  createdAt: "2026-08-25T00:00:00.000Z",
  updatedAt: "2026-08-25T00:00:00.000Z",
};

function chooseCreationRoom(designation = ROOM.designation) {
  fireEvent.focus(screen.getByRole("combobox", { name: /itemDetails\.room/ }));
  fireEvent.click(screen.getByRole("option", { name: new RegExp("^" + designation + " ·") }));
}

describe("inventory setup actions", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("creates a room when no responsible employee exists yet", async () => {
    const onSave = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      if (String(input) === "/api/users") {
        return { ok: true, json: async () => ({ users: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ room: ROOM }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InventoryRoomFormModal
        building={BUILDING}
        room={null}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByLabelText("inventory.roomDesignation"), {
      target: { value: "101" },
    });
    const saveButton = screen.getByRole("button", { name: "common.save" });
    expect((saveButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(saveButton);

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(ROOM));
    const createCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes(`/api/inventory/buildings/${BUILDING.id}/rooms`),
    );
    expect(createCall).toBeDefined();
    const request = createCall?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toMatchObject({
      designation: "101",
      floorNumber: 1,
      primaryResponsibleId: null,
    });
  });

  it("shows why item creation is unavailable before the first room exists", () => {
    render(<InventoryItemCreateForm rooms={[]} />);

    expect(
      (screen.getByRole("button", { name: "createItem.add" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("createItem.noRooms");
  });

  it("blocks an incomplete creation and submits after the missing data is supplied", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ item: { id: ROOM.id } }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<InventoryItemCreateForm rooms={[ROOM]} openInitially />);
    const submit = screen.getByRole("button", { name: "createItem.create" }) as HTMLButtonElement;
    fireEvent.click(submit);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/items\.type/), { target: { value: "components" } });
    fireEvent.change(screen.getByLabelText(/items\.name/), { target: { value: "Cable" } });
    fireEvent.click(screen.getByRole("button", { name: "camera.open" }));
    fireEvent.click(screen.getByRole("button", { name: "capture-test-photo" }));
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(fetchMock).not.toHaveBeenCalled();

    const room = screen.getByRole("combobox", { name: /itemDetails\.room/ });
    fireEvent.change(room, { target: { value: ROOM.designation } });
    expect(screen.getByRole("listbox", { name: /itemDetails\.room/ })).toBeDefined();
    fireEvent.keyDown(room, { key: "Enter" });
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(fetchMock).not.toHaveBeenCalled();
    chooseCreationRoom();
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toMatchObject({ name: "Cable", category: "components", roomId: ROOM.id });
  });

  it("shows the 1C code for all general categories to administrators and preserves it when the category changes", async () => {
    const fetchMock = vi.fn(async (
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ) => {
      void _input;
      void _init;
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<InventoryItemCreateForm rooms={[ROOM]} openInitially canViewOneCCode />);

    const typeInput = screen.getByLabelText(/items\.type/);
    expect(screen.queryByLabelText(/itemDetails\.oneCCode/)).toBeNull();

    fireEvent.change(typeInput, { target: { value: "electrical_equipment" } });
    fireEvent.change(screen.getByLabelText(/itemDetails\.oneCCode/), {
      target: { value: "00000001491" },
    });

    for (const category of ["components", "electronics", "household_inventory", "electrical_equipment", "furniture"]) {
      fireEvent.change(typeInput, { target: { value: category } });
      expect((screen.getByLabelText(/itemDetails\.oneCCode/) as HTMLInputElement).value).toBe("00000001491");
    }

    fireEvent.change(screen.getByLabelText(/items\.name/), {
      target: { value: "Office chair" },
    });
    fireEvent.click(screen.getByRole("button", { name: "camera.open" }));
    fireEvent.click(screen.getByRole("button", { name: "capture-test-photo" }));
    chooseCreationRoom();
    fireEvent.click(screen.getByRole("button", { name: "createItem.create" }));

    await waitFor(() => {
      const createCall = fetchMock.mock.calls.find(([input]) =>
        String(input) === "/api/inventory/items",
      );
      expect(createCall).toBeDefined();
      expect(JSON.parse(String((createCall?.[1] as RequestInit).body))).toMatchObject({
        category: "furniture",
        oneCCode: "00000001491",
      });
    });
  });

  it("requires a fresh room selection after changing buildings or reopening creation", () => {
    const otherBuilding = { ...BUILDING, id: "other-building", name: "Other building" };
    const otherRoom = { ...ROOM, id: "other-room", buildingId: otherBuilding.id, designation: "201" };
    render(<InventoryItemCreateForm buildings={[BUILDING, otherBuilding]} rooms={[ROOM, otherRoom]} />);

    const open = () => fireEvent.click(screen.getByRole("button", { name: "createItem.add" }));
    const room = () => screen.getByRole<HTMLInputElement>("combobox", { name: /itemDetails\.room/ });
    open();
    chooseCreationRoom();
    fireEvent.change(screen.getByLabelText("analytics.buildingFilter"), { target: { value: otherBuilding.id } });
    expect(room().value).toBe("");
    fireEvent.focus(room());
    expect(screen.getAllByRole("option", { name: /inventory\.floorShort/ }).map((option) => option.textContent)).toEqual(["201 · inventory.floorShort 1"]);
    chooseCreationRoom(otherRoom.designation);
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    open();
    expect(room().value).toBe("");
  });

  it("rejects an archived room resolved from its QR before opening item creation", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      resolution: {
        status: "resolved",
        qrStatus: "active",
        canonicalKey: ROOM.qrCode,
        target: {
          kind: "room",
          id: ROOM.id,
          status: "archived",
          title: ROOM.designation,
          buildingName: BUILDING.name,
        },
      },
    })));
    render(<InventoryBuildingsManager initialBuildings={[]} actorRole="admin" />);

    fireEvent.click(screen.getByRole("button", { name: "building.scanRoom" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: ROOM.qrCode } });
    fireEvent.click(screen.getByRole("button", { name: "scanner.verify" }));

    expect((await screen.findByRole("alert")).textContent).toBe("scanner.invalidCode");
    expect(screen.queryByRole("dialog", { name: "createItem.add" })).toBeNull();
  });

  it("omits archived rooms from the item creation picker", () => {
    const archivedRoom = { ...ROOM, id: "archived-room", designation: "102", status: "archived" as const };
    render(<InventoryItemCreateForm rooms={[ROOM, archivedRoom]} openInitially />);

    fireEvent.focus(screen.getByRole("combobox", { name: /itemDetails\.room/ }));
    const roomList = screen.getByRole("listbox", { name: /itemDetails\.room/ });
    expect(within(roomList).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "101 · inventory.floorShort 1",
    ]);
  });

  it("hides the 1C code by default for every general category and omits it from the creation request", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      void _input;
      void _init;
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<InventoryItemCreateForm rooms={[ROOM]} openInitially />);

    const typeInput = screen.getByLabelText(/items\.type/);
    for (const category of ["electronics", "electrical_equipment", "components", "household_inventory", "furniture"]) {
      fireEvent.change(typeInput, { target: { value: category } });
      expect(screen.queryByLabelText(/itemDetails\.oneCCode/)).toBeNull();
    }
    fireEvent.change(screen.getByLabelText(/items\.name/), { target: { value: "Office chair" } });
    fireEvent.click(screen.getByRole("button", { name: "camera.open" }));
    fireEvent.click(screen.getByRole("button", { name: "capture-test-photo" }));
    chooseCreationRoom();
    fireEvent.click(screen.getByRole("button", { name: "createItem.create" }));

    await waitFor(() => {
      const createCall = fetchMock.mock.calls.find(([input]) => String(input) === "/api/inventory/items");
      expect(createCall).toBeDefined();
      const body = JSON.parse(String((createCall?.[1] as RequestInit).body));
      expect(body.category).toBe("furniture");
      expect("oneCCode" in body).toBe(false);
    });
  });

  it("keeps the 1C code absent for IT equipment even with administrator permission", () => {
    render(<InventoryItemCreateForm rooms={[ROOM]} openInitially inventorySection="it" canViewOneCCode />);
    const typeInput = screen.getByLabelText(/items\.type/);
    for (const category of ["wifi_access_point", "camera"]) {
      fireEvent.change(typeInput, { target: { value: category } });
      expect(screen.queryByLabelText(/itemDetails\.oneCCode/)).toBeNull();
    }
  });

  it("omits a previously typed 1C code after administrator permission is revoked before submission", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      void _input;
      void _init;
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<InventoryItemCreateForm rooms={[ROOM]} openInitially canViewOneCCode />);
    fireEvent.change(screen.getByLabelText(/items\.type/), { target: { value: "electronics" } });
    fireEvent.change(screen.getByLabelText(/items\.name/), { target: { value: "Ноутбук" } });
    fireEvent.change(screen.getByLabelText(/itemDetails\.oneCCode/), { target: { value: "00003254" } });
    view.rerender(<InventoryItemCreateForm rooms={[ROOM]} openInitially canViewOneCCode={false} />);
    expect(screen.queryByLabelText(/itemDetails\.oneCCode/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "camera.open" }));
    fireEvent.click(screen.getByRole("button", { name: "capture-test-photo" }));
    chooseCreationRoom();
    fireEvent.click(screen.getByRole("button", { name: "createItem.create" }));
    await waitFor(() => {
      const createCall = fetchMock.mock.calls.find(([input]) => String(input) === "/api/inventory/items");
      expect(createCall).toBeDefined();
      expect("oneCCode" in JSON.parse(String((createCall?.[1] as RequestInit).body))).toBe(false);
    });
  });

  it.each([
    ["B207", "В201", "B210", "В202", "B203"],
    ["E207", "Е201", "E210", "Е202", "E203"],
    ["K207", "К201", "K210", "К202", "K203"],
    ["107", "101", "110", "102", "103"],
    ["G207", "G201", "G210", "G202", "G203"],
  ])("orders all room numbers naturally in the create form: %s", (...names) => {
    const rooms = names.map((designation, index) => ({ ...ROOM, id: `room-${index}`, designation, floorNumber: 2 }));
    render(<InventoryItemCreateForm rooms={rooms} openInitially />);
    const select = screen.getByRole<HTMLInputElement>("combobox", { name: /itemDetails\.room/ });
    fireEvent.focus(select);
    expect(screen.getAllByRole("option", { name: /inventory\.floorShort/ }).map((option) => option.textContent)).toEqual(
      [names[1], names[3], names[4], names[0], names[2]].map((name) => name + " · inventory.floorShort 2"),
    );
    expect(select.value).toBe("");
    expect(rooms.map(row => row.designation)).toEqual(names);
  });

  it("orders item room choices by floor and then A, B, D and E blocks", () => {
    const rooms = [
      { ...ROOM, id: "room-e-2", designation: "E201", floorNumber: 2 },
      { ...ROOM, id: "room-d-1", designation: "D110", floorNumber: 1 },
      { ...ROOM, id: "room-b-1", designation: "B105", floorNumber: 1 },
      { ...ROOM, id: "room-a-10", designation: "A110", floorNumber: 1 },
      { ...ROOM, id: "room-a-2", designation: "A102", floorNumber: 1 },
      { ...ROOM, id: "room-e-1", designation: "E101", floorNumber: 1 },
      { ...ROOM, id: "room-b-2", designation: "B201", floorNumber: 2 },
    ];

    render(<InventoryItemCreateForm rooms={rooms} openInitially />);

    const roomSelect = screen.getByRole<HTMLInputElement>("combobox", { name: /itemDetails\.room/ });
    fireEvent.focus(roomSelect);
    expect(screen.getAllByRole("option", { name: /inventory\.floorShort/ }).map((option) => option.textContent)).toEqual([
      "A102 · inventory.floorShort 1", "A110 · inventory.floorShort 1", "B105 · inventory.floorShort 1",
      "D110 · inventory.floorShort 1", "E101 · inventory.floorShort 1", "B201 · inventory.floorShort 2",
      "E201 · inventory.floorShort 2",
    ]);
    expect(roomSelect.value).toBe("");
  });

  it("allows creating a room on floor zero in the Main Campus", async () => {
    const onSave = vi.fn();
    const mainCampus = { ...BUILDING, name: "The Main Campus" };
    const groundFloorRoom = { ...ROOM, floorNumber: 0 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      if (String(input) === "/api/users") {
        return { ok: true, json: async () => ({ users: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ room: groundFloorRoom }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <InventoryRoomFormModal
        building={mainCampus}
        room={null}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByLabelText("inventory.roomDesignation"), {
      target: { value: "001" },
    });
    fireEvent.change(screen.getByLabelText("inventory.floor"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(groundFloorRoom));
    const createCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes(`/api/inventory/buildings/${BUILDING.id}/rooms`),
    );
    expect(JSON.parse(String(createCall?.[1]?.body))).toMatchObject({
      designation: "001",
      floorNumber: 0,
    });
  });

  it("searches after two characters and assigns the selected responsible employee to a room", async () => {
    const employee = {
      id: "33333333-3333-4333-8333-333333333333",
      fullName: "Алия Серикова",
      email: "aliya@example.test",
      role: "employee" as const,
    };
    const onSave = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      if (String(input).startsWith("/api/inventory/transfer-recipient-candidates")) {
        return { ok: true, json: async () => ({ users: [employee] }) } as Response;
      }
      return { ok: true, json: async () => ({ room: ROOM }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<InventoryRoomFormModal building={BUILDING} room={null} onClose={vi.fn()} onSave={onSave} />);

    const responsibleInput = screen.getByLabelText("room.responsible");
    fireEvent.focus(responsibleInput);
    fireEvent.change(responsibleInput, { target: { value: "А" } });
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(responsibleInput, { target: { value: "Ал" } });
    const option = await screen.findByRole("option", { name: /Алия Серикова/ });
    fireEvent.click(option);
    fireEvent.change(screen.getByLabelText("inventory.roomDesignation"), {
      target: { value: "101" },
    });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(ROOM));
    const createCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes(`/api/inventory/buildings/${BUILDING.id}/rooms`),
    );
    expect(JSON.parse(String(createCall?.[1]?.body))).toMatchObject({
      primaryResponsibleId: employee.id,
    });
  });

  it("searches after two characters and submits the selected responsible administrator", async () => {
    const administrator = {
      id: "33333333-3333-4333-8333-333333333333",
      fullName: "Алия Серикова",
      email: "aliya@example.test",
      role: "admin" as const,
    };
    const fetchMock = vi.fn(async (
      input: RequestInfo | URL,
      _init?: RequestInit,
    ) => {
      void _init;
      if (String(input).startsWith("/api/inventory/transfer-recipient-candidates")) {
        return { ok: true, json: async () => ({ users: [administrator] }) } as Response;
      }
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<InventoryItemCreateForm rooms={[ROOM]} openInitially canViewOneCCode />);

    fireEvent.change(screen.getByLabelText(/items\.name/), {
      target: { value: "Монитор" },
    });
    fireEvent.change(screen.getByLabelText(/items\.type/), {
      target: { value: "electrical_equipment" },
    });
    fireEvent.change(screen.getByLabelText(/itemDetails\.oneCCode/), {
      target: { value: "00000001491" },
    });
    fireEvent.change(screen.getByLabelText(/createItem\.barcode/), {
      target: { value: "RESP-1001" },
    });
    const responsibleInput = screen.getByLabelText(/createItem\.responsible/);
    fireEvent.focus(responsibleInput);
    fireEvent.change(responsibleInput, { target: { value: "Ал" } });
    expect(fetchMock).not.toHaveBeenCalled();
    const option = await screen.findByRole("option", { name: /Алия Серикова/ });
    fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: "camera.open" }));
    fireEvent.click(screen.getByRole("button", { name: "capture-test-photo" }));
    chooseCreationRoom();
    fireEvent.click(screen.getByRole("button", { name: "createItem.create" }));

    await waitFor(() => {
      const createCall = fetchMock.mock.calls.find(([input]) =>
        String(input) === "/api/inventory/items",
      );
      expect(createCall).toBeDefined();
      expect(JSON.parse(String((createCall?.[1] as RequestInit).body))).toMatchObject({
        category: "electrical_equipment",
        oneCCode: "00000001491",
        responsibleUserId: administrator.id,
        photos: [
          {
            imageDataUrl: "data:image/jpeg;base64,/9j/",
            width: 1,
            height: 1,
          },
        ],
      });
    });
    expect(fetchMock.mock.calls.some(([input]) =>
      String(input).includes("includeSelf=1"),
    )).toBe(true);
  });

  it("creates components with a supplied barcode", async () => {
    const fetchMock = vi.fn(async (
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ) => {
      void _input;
      void _init;
      return { ok: true, json: async () => ({ item: {} }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<InventoryItemCreateForm rooms={[ROOM]} openInitially />);

    fireEvent.change(screen.getByLabelText(/items\.name/), {
      target: { value: "Кабель питания" },
    });
    fireEvent.change(screen.getByLabelText(/createItem\.barcode/), {
      target: { value: "COMPONENT-123" },
    });
    fireEvent.change(screen.getByLabelText(/items\.type/), {
      target: { value: "components" },
    });
    expect((screen.getByLabelText(/createItem\.barcode/) as HTMLInputElement).value).toBe("COMPONENT-123");
    expect(screen.getByText("createItem.componentsNoBarcode")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "camera.open" }));
    fireEvent.click(screen.getByRole("button", { name: "capture-test-photo" }));
    chooseCreationRoom();
    fireEvent.click(screen.getByRole("button", { name: "createItem.create" }));

    await waitFor(() => {
      const createCall = fetchMock.mock.calls.find(([input]) =>
        String(input) === "/api/inventory/items",
      );
      expect(createCall).toBeDefined();
      expect(JSON.parse(String((createCall?.[1] as RequestInit).body))).toMatchObject({
        category: "components",
        barcode: "COMPONENT-123",
      });
    });
  });

  it("explains how to add an inspection assignee when none exist", () => {
    render(
      <InventoryInspectionsManager
        actorRole="admin"
        currentUserId="33333333-3333-4333-8333-333333333333"
        initialInspections={[]}
        initialInspectionId={null}
        rooms={[ROOM]}
        technicians={[]}
        canExport={false}
      />,
    );

    expect(screen.getByRole("status").textContent).toContain(
      "inspections.noTechnicians",
    );
    expect(
      (screen.getByLabelText("inspections.assignee") as HTMLSelectElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", {
        name: "inspections.create",
      }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      screen.getByRole("link", { name: "inspections.manageUsers" }).getAttribute(
        "href",
      ),
    ).toBe("/users");
  });
});
