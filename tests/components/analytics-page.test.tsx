import AnalyticsPage from "@/app/(protected)/analytics/page";
import { STORY_ITEM_DTO } from "@/stories/inventory-fixtures";
import { fireEvent,render,screen,within } from "@testing-library/react";
import { afterEach,beforeEach,expect,it,vi } from "vitest";

vi.mock("@/lib/server/security/page-access", () => ({ requireAuthorizedPage: async () => ({ userId: "warehouse", role: "warehouse", sessionVersion: 1 }) }));
vi.mock("@/lib/server/security/request-user", () => ({ authorizationActor: (user: unknown) => user }));
vi.mock("@/lib/server/application", () => ({ getApplicationServices: () => ({ items: { listItems: async () => records } }) }));
vi.mock("@/components/AppSettingsProvider", () => ({ useAppSettings: () => ({ locale: "en-US", dataLabel: (value: string) => value, t: (key: string) => key }) }));

const records = (["active", "maintenance", "decommissioned", "decommissioned_in_use"] as const).map((status, index) => ({
  ...STORY_ITEM_DTO, id: `item-${index}`, name: `Asset ${status}`, status, quantity: index + 1,
}));
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

it("lets analytics users open inventory records for every lifecycle status", async () => {
  render(await AnalyticsPage());
  for (const record of records) {
    fireEvent.doubleClick(screen.getByRole("button", { name: new RegExp(`^${record.status}(?![a-z_])`) }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([`/items/${record.id}`]);
    fireEvent.click(within(dialog).getByRole("button", { name: "common.close" }));
  }
});

it("shows summed units in all quantity charts and summed currency in the value chart", async () => {
  const { container } = render(await AnalyticsPage());
  const totals = Array.from(container.querySelectorAll(".chart-total"), (element) => element.textContent);
  const totalUnits = records.reduce((sum, record) => sum + record.quantity, 0);
  const totalMoney = records.reduce((sum, record) => sum + record.quantity * record.unitPrice, 0);
  const numberFormatter = new Intl.NumberFormat("en-US");

  expect(totals).toHaveLength(7);
  expect(totals.filter((total) => total === numberFormatter.format(totalUnits))).toHaveLength(6);
  expect(totals).toContain(`${numberFormatter.format(totalMoney)} ₸`);
  expect(container.querySelectorAll(".chart-unit")[0]?.textContent).toBe("analytics.chartUnits");

  fireEvent.change(screen.getByLabelText("analytics.buildingFilter"), { target: { value: "missing-building" } });
  expect(Array.from(container.querySelectorAll(".chart-total"), (element) => element.textContent))
    .toEqual(["0", "0", "0", "0", "0 ₸", "0", "0"]);
});
