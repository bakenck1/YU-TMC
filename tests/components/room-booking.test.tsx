import RoomBookingCard from "@/components/RoomBookingCard";
import RoomWorkspaceView from "@/components/RoomWorkspaceView";
import { translate,type TranslationKey } from "@/lib/i18n";
import { render,screen } from "@testing-library/react";
import { describe,expect,it,vi } from "vitest";

vi.mock("@/components/AppSettingsProvider", () => ({
  useAppSettings: () => ({ t: (key: TranslationKey) => translate("ru", key) }),
}));
vi.mock("@/components/ProblemReportButton", () => ({ default: () => null }));

const available = { status: "available", href: "https://qabyldau.yu.edu.kz/?room=tmc_11111111-1111-4111-8111-111111111111" } as const;

describe("room booking", () => {
  it("explains prelaunch without a broken external link", () => {
    render(<RoomBookingCard booking={{ status: "coming_soon" }} />);
    expect(screen.getByText("Скоро")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Записаться на приём" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toContain("скоро");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("offers a normal same-tab link to the exact selected office", () => {
    render(<RoomBookingCard booking={available} />);
    const link = screen.getByRole("link", { name: "Записаться на приём" });
    expect(link.getAttribute("href")).toBe(available.href);
    expect(link.getAttribute("target")).toBeNull();
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(screen.queryByText("Скоро")).toBeNull();
  });

  it.each(["authentication_required", "denied"] as const)("offers public booking without showing inventory in the %s state", (access) => {
    render(<RoomWorkspaceView room={access === "denied" ? { access, items: [] } : { access }} authenticated={access === "denied"} returnTo="/rooms/qr/private" booking={available} />);
    expect(screen.getByRole("link", { name: "Записаться на приём" }).getAttribute("href")).toBe(available.href);
    expect(screen.queryByText("Всего ТМЦ")).toBeNull();
    if (access === "authentication_required") {
      expect(screen.getByRole("link", { name: "Войти" }).getAttribute("href")).toBe("/login?returnTo=%2Frooms%2Fqr%2Fprivate");
    }
  });

  it("does not render an unavailable or unpublished service", () => {
    const { container } = render(<RoomBookingCard booking={{ status: "hidden" }} />);
    expect(container.textContent).toBe("");
  });
});
