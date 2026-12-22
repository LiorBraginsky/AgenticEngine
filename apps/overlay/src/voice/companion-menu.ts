import { Menu } from "@tauri-apps/api/menu";
import type { CompanionMenuEntry, CompanionMenuId } from "./companion.js";

let open: Menu | undefined;

export function popupCompanionMenu(entries: CompanionMenuEntry[], pick: (id: CompanionMenuId) => void): void {
  void (async () => {
    const old = open;
    open = undefined;
    await old?.close().catch(() => {});
    const menu = await Menu.new({
      items: entries.map((e) => {
        if (e.kind === "separator") return { item: "Separator" as const };
        const base = { id: e.id, text: e.label, enabled: e.enabled, action: () => pick(e.id) };
        return e.checked === undefined ? base : { ...base, checked: e.checked };
      }),
    });
    open = menu;
    await menu.popup();
  })().catch(() => {});
}
