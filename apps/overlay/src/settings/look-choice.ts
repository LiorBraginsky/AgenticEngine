import { demoVoice } from "../presence/demo-voice.js";
import { portrait } from "../presence/portrait.js";
import { DEFAULT_PRESENCE, parsePresencePref, type PresencePref } from "../presence/prefs.js";
import { LOOKS, lookOf, withLook, type LookId } from "../presence/presets.js";
import { mountPresence, type PresenceDeps, type PresenceHandle } from "../presence/render.js";
import { pictureList, segments } from "../ui/index.js";
import { h, put, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import type { Callbacks } from "./ui-types.js";

const STATES = [
  { value: "idle", label: "Idle" },
  { value: "listening", label: "Listening" },
  { value: "thinking", label: "Thinking" },
  { value: "working", label: "Working" },
  { value: "speaking", label: "Speaking" },
] as const;
type Shown = (typeof STATES)[number]["value"];

export interface LookChoice {
  readonly el: HTMLElement;
  show(pref: PresencePref): void;
  open(): void;
  leave(): void;
}

export function lookChoice(cb: Pick<Callbacks, "edit">, deps?: PresenceDeps): LookChoice {
  let pref: PresencePref = DEFAULT_PRESENCE;
  let state: Shown = "idle";
  let live: { presence: PresenceHandle; stop(): void } | undefined;
  const list = pictureList<LookId>({
    label: nameOf("presence"),
    name: "presence-look",
    items: LOOKS.map(({ id, name }) => ({ value: id, label: name, picture: portrait(id) })),
    onChange: (look) => cb.edit((d) => { d.presence = withLook(parsePresencePref(d.presence), look); }),
  });
  const actor = h("span");
  const voice = portrait("voice-only");
  const stage = h("div", { className: "lk-stage", attrs: { "aria-hidden": "true" } });
  const states = segments<Shown>("Show it", STATES, (next) => { state = next; draw(); }, "presence-state");
  const says = h("p", { className: "hint" });
  const el = setting("look-choice", h("div", { className: "lk-appears" }, [list.el, h("div", { className: "lk-show" }, [stage, says, states.el])]));
  el.hidden = true;

  function draw(): void {
    states.show(state);
    live?.presence.update({ state, label: "", elapsedMs: 0 });
  }

  return {
    el,
    show(next) {
      pref = next;
      el.hidden = false;
      const look = lookOf(pref);
      list.show(look);
      says.textContent = LOOKS.find(({ id }) => id === look)?.says ?? "";
      states.el.hidden = look === "voice-only";
      put(stage, [look === "voice-only" ? voice : actor]);
      live?.presence.setPref(pref);
      draw();
    },
    open() {
      if (live !== undefined) return;
      const presence = mountPresence(actor, pref, "xl", state, deps);
      live = { presence, stop: demoVoice(() => state === "listening", presence.setLevel) };
    },
    leave() {
      live?.stop();
      live?.presence.destroy();
      live = undefined;
      actor.replaceChildren();
    },
  };
}
