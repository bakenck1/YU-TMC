"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useAppSettings } from "@/components/AppSettingsProvider";
import type { RoomDto } from "@/lib/contracts/inventory-locations";
import { normalizeInventoryRoomSearch } from "@/lib/inventory-room-floors";

type RoomOption = Pick<RoomDto, "id" | "designation" | "floorNumber">;

export default function InventoryRoomPicker({
  rooms,
  value,
  onChange,
  label,
  disabled,
}: {
  rooms: RoomOption[];
  value: string;
  onChange: (id: string) => void;
  label: ReactNode;
  disabled?: boolean;
}) {
  const { t } = useAppSettings();
  const id = useId();
  const picker = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const expanded = open && !disabled;
  const selectedRoom = rooms.find((room) => room.id === value);
  const normalizedQuery = normalizeInventoryRoomSearch(query);
  const matches = rooms.filter((room) =>
    normalizeInventoryRoomSearch(room.designation).includes(normalizedQuery),
  );
  const activeRoom = expanded ? matches[activeIndex] : undefined;
  const activeOptionId = activeRoom ? `${id}-${activeRoom.id}` : undefined;
  const labelId = `${id}-label`;
  const listboxId = `${id}-rooms`;
  const roomLabel = (room: RoomOption) =>
    `${room.designation} · ${t("inventory.floorShort")} ${room.floorNumber}`;

  useLayoutEffect(() => {
    if (expanded) picker.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);

  useEffect(() => {
    if (activeOptionId) document.getElementById(activeOptionId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeOptionId]);

  function close() {
    setOpen(false);
    setQuery("");
    setActiveIndex(-1);
  }

  function select(room: RoomOption) {
    onChange(room.id);
    close();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex(event.key === "ArrowDown"
        ? Math.min(activeIndex + 1, matches.length - 1)
        : activeIndex < 0 ? matches.length - 1 : Math.max(activeIndex - 1, 0));
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      if (activeRoom) select(activeRoom);
    } else if (event.key === "Escape" && open) {
      event.stopPropagation();
      close();
    }
  }

  return (
    <div ref={picker} className="relative text-sm">
      <label id={labelId} htmlFor={id} className="block text-zinc-600">{label}</label>
      <div className="relative mt-1">
        <input
          id={id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? listboxId : undefined}
          aria-activedescendant={activeOptionId}
          aria-required="true"
          autoComplete="off"
          disabled={disabled}
          value={selectedRoom ? roomLabel(selectedRoom) : query}
          placeholder={t("tmc.bulk.chooseRoom")}
          onFocus={(event) => { event.currentTarget.select(); setOpen(true); }}
          onClick={() => setOpen(true)}
          onBlur={close}
          onChange={(event) => {
            onChange("");
            setQuery(event.target.value);
            setActiveIndex(-1);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          className="min-h-11 w-full rounded-xl border border-black/10 bg-white px-3 py-2.5 pr-9 text-base outline-none placeholder:text-zinc-600 focus:border-emerald-500 disabled:bg-zinc-100 sm:text-sm"
        />
        <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
      </div>
      {expanded ? (
        <div className="mt-1 rounded-xl border border-black/10 bg-white shadow-sm">
          <div id={listboxId} role="listbox" aria-labelledby={labelId} className="max-h-[min(30rem,65dvh)] overflow-y-auto p-1">
            {matches.map((room, index) => (
              <button
                key={room.id}
                id={`${id}-${room.id}`}
                type="button"
                role="option"
                aria-selected={room.id === value}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => select(room)}
                className={`block min-h-10 w-full rounded-lg px-3 py-2 text-left hover:bg-emerald-50 [@media(pointer:fine)]:min-h-6 [@media(pointer:fine)]:py-0.5 ${index === activeIndex ? "bg-emerald-50" : ""}`}
              >
                {roomLabel(room)}
              </button>
            ))}
          </div>
          {matches.length === 0 ? <p role="status" className="px-3 pb-2 text-zinc-500">{t("inventory.noMatchingRooms")}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
