import type { WindowKind } from "@agentic/contracts";
import type { PillPref, PillPosition } from "../appearance/prefs.js";
import { CONVERSATION_TITLE } from "../palette/commands.js";
import type { PresenceMode } from "../presence/presets.js";
import { DEFAULT_PRESENCE } from "../presence/prefs.js";
import { mountPresence } from "../presence/render.js";
import { h, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";

type Spot = Exclude<PillPosition, "custom">;
interface Place { readonly x: number; readonly y: number }

const SPOTS: readonly { at: Spot; name: string; place: Place }[] = [
  { at: "top-left", name: "Top left", place: { x: 0, y: 0 } },
  { at: "top-center", name: "Top centre", place: { x: 0.5, y: 0 } },
  { at: "top-right", name: "Top right", place: { x: 1, y: 0 } },
  { at: "bottom-left", name: "Bottom left", place: { x: 0, y: 1 } },
  { at: "bottom-center", name: "Bottom centre", place: { x: 0.5, y: 1 } },
  { at: "bottom-right", name: "Bottom right", place: { x: 1, y: 1 } },
];
const PLACES = Object.fromEntries(SPOTS.map(({ at, place }) => [at, place])) as Readonly<Record<Spot, Place>>;

const SPOT_HINT = "Click a dashed spot to move the voice pill there. Or drag it on the screen.";
const DRAGGED_HINT = "You dragged the voice pill here. Click a dashed spot to move it there.";

const windowKind = (kind: WindowKind): Record<string, string> => ({ "data-window": kind, "aria-hidden": "true" });

function put(el: HTMLElement, { x, y }: Place, margin: string): void {
  el.style.setProperty("--lk-x", String(x));
  el.style.setProperty("--lk-y", String(y));
  el.style.setProperty("--lk-gap", margin);
}

const EDGE = "14px";
const NO_EDGE = "0px";

function miniPalette(): HTMLElement {
  const item = (title: string, selected: boolean): HTMLElement => h("div", { className: "pl-item", text: title, attrs: { "aria-selected": String(selected) } });
  const list = h("div", { className: "pl-list" }, [item(CONVERSATION_TITLE, true), item("Memory", false)]);
  list.style.setProperty("--pl-at", "0");
  return h("div", { className: "palette lk-palette", attrs: windowKind("palette") }, [
    h("div", { className: "pl-search", text: "Ask Engine anything…" }),
    h("div", { className: "pl-body" }, [list]),
  ]);
}

export interface LookPreview {
  readonly el: HTMLElement;
  show(pill: PillPref, mode: PresenceMode): void;
}

export function mountLookPreview(host: HTMLElement, onPlace: (at: Spot) => void): LookPreview {
  const spots = SPOTS.map(({ at, name, place }) => {
    const spot = h("button", { className: "lk-spot", title: name, attrs: { type: "button", "aria-label": name, "data-place": at } });
    put(spot, place, EDGE);
    spot.addEventListener("click", () => onPlace(at));
    return spot;
  });
  const orb = h("span", { className: "lk-orb" });
  const pill = h("div", { className: "lk-pill", attrs: { id: "voice-pill", ...windowKind("pill") } }, [
    orb,
    h("span", { className: "lk-words" }, [h("span", { className: "lk-asked", text: "What’s tomorrow?" }), h("span", { text: "Two meetings" })]),
  ]);
  const hint = h("p", { className: "hint lk-hint", attrs: { id: "look-place-hint" } });
  const desk = h("div", { className: "lk-desk", attrs: { role: "group", "aria-label": nameOf("pill-position"), "aria-describedby": hint.id } }, [miniPalette(), ...spots, pill]);
  const el = setting("pill-position", h("div", { className: "lk-top" }, [desk, hint]));
  el.hidden = true;
  host.prepend(el);
  const presence = mountPresence(orb, DEFAULT_PRESENCE, "lg");

  return {
    el,
    show({ position, custom, style }, mode) {
      el.hidden = false;
      const dragged = position === "custom" ? custom : null;
      if (dragged) put(pill, dragged, NO_EDGE);
      else put(pill, PLACES[position === "custom" ? "top-right" : position], EDGE);
      for (const spot of spots) spot.setAttribute("aria-pressed", String(spot.dataset["place"] === position));
      hint.textContent = dragged ? DRAGGED_HINT : SPOT_HINT;
      pill.dataset["style"] = style;
      presence.setPref({ ...DEFAULT_PRESENCE, mode });
      presence.update({ state: "idle", label: "", elapsedMs: 0 });
    },
  };
}
