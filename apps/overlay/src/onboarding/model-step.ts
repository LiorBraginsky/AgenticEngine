/**
 * Onboarding step "Who should do my thinking?": a grid of the ways Engine can think, and under it
 * the picked one's own short flow (a key field, the models on this Mac, a sign-in). The flow is
 * Settings' quick setup, embedded (settings/provider-setup.ts): the same writes through the same
 * routes, so nothing is stored here that Settings could not store.
 *
 * The step object outlives the card's redraws: the grid is rebuilt on every draw, the flow's
 * element is kept and put back, so a typed key or a running write survives a redraw.
 * textContent only, never innerHTML.
 */
import type { SettingsApiDeps } from "../settings/api.js";
import { CUSTOM_ENDPOINT, mountProviderSetup, setupOptions, type ProviderSetup, type SetupChoice, type SetupOption } from "../settings/provider-setup.js";
import { icon } from "../ui/ds.js";
import type { SettingsView } from "../settings/types.js";

export interface ModelStepDeps {
  /** How to reach the Engine; asked once, when the step is first drawn. */
  api: () => Promise<SettingsApiDeps>;
  /** The grid changed (a pick, the Engine's settings): draw the card again, focus on `focus`. */
  redraw: (focus?: string) => void;
  /** Only the flow changed height: the window must be resized, nothing redrawn. */
  onResize?: () => void;
}

export interface ModelStep {
  render(body: HTMLElement): void;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SVG_NS = "http://www.w3.org/2000/svg";
/** Path data is the Engine's catalogue text: only what path data is made of, and not endless. */
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAaEe0-9 ,.+-]{1,8000}$/;

/** A tile's mark: the provider's own from the catalogue, the laptop for this Mac, a plug for Other, else an empty slot of the same size. */
function mark(o: SetupOption): Element {
  if (o.choice === "local" || o.choice === CUSTOM_ENDPOINT) {
    const i = icon(o.choice === "local" ? "laptop" : "plug", 22);
    i.classList.add("ob-logo");
    return i;
  }
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ob-logo");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "22");
  svg.setAttribute("height", "22");
  svg.setAttribute("aria-hidden", "true");
  if (o.logo !== undefined && PATH_DATA.test(o.logo)) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", o.logo);
    path.setAttribute("fill", "currentColor");
    svg.appendChild(path);
  }
  return svg;
}

export function createModelStep(deps: ModelStepDeps): ModelStep {
  const flow = el("div", "ob-flow");
  let setup: ProviderSetup | undefined;
  let mounting = false;
  let view: SettingsView | null = null;
  let picked: SetupChoice | undefined;
  let destroyed = false;

  const mount = async (): Promise<void> => {
    if (setup !== undefined || mounting) return;
    mounting = true;
    const api = await deps.api();
    mounting = false;
    if (destroyed) return;
    setup = mountProviderSetup(flow, {
      api,
      embedded: true,
      onRender: () => deps.onResize?.(),
      onView: (v) => {
        view = v;
        deps.redraw();
      },
    });
    // A tile picked while the Engine's address was still being read.
    if (picked !== undefined) setup.open(picked);
  };

  const pick = (choice: SetupChoice): void => {
    // While a key or settings write runs the flow keeps its screen, so the pick stays too.
    if (setup !== undefined && !setup.open(choice)) return;
    picked = choice;
    deps.redraw(`.ob-prov[data-choice="${choice}"]`);
  };

  return {
    render(body): void {
      body.append(
        el("h1", "ob-title", "Who should do my thinking?"),
        el("p", "ob-text", "Pick one. You can switch any time in Settings."),
      );
      const options = setupOptions(view);
      const grid = el("div", "ob-tiles ob-provs");
      grid.setAttribute("role", "radiogroup");
      grid.setAttribute("aria-label", "Who should do my thinking?");
      const usable = options.filter((o) => !o.disabled);
      options.forEach((o) => {
        const b = el("button", "ob-prov");
        b.type = "button";
        b.dataset["choice"] = o.choice;
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(o.choice === picked));
        b.disabled = o.disabled;
        // One tab stop for the group: the pick, else the first tile that can be picked.
        b.tabIndex = o.choice === (picked ?? usable[0]?.choice) ? 0 : -1;
        b.appendChild(mark(o));
        const text = el("span", "ob-tile-text");
        text.append(el("span", "ob-tile-name", o.name), el("span", "ob-vkind", o.inUse ? "In use" : o.note));
        b.appendChild(text);
        b.addEventListener("click", () => pick(o.choice));
        b.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
          const at = usable.findIndex((u) => u.choice === o.choice);
          if (d === 0 || at < 0) return;
          e.preventDefault();
          const next = usable[(at + d + usable.length) % usable.length];
          if (next !== undefined) pick(next.choice);
        });
        grid.appendChild(b);
      });
      body.append(grid, flow);
      if (setup === undefined) void mount();
      // First run may show the card before the Engine listens: ask again each time the step is shown.
      else if (view === null) setup.refresh();
    },
    destroy(): void {
      destroyed = true;
      setup?.destroy();
    },
  };
}
