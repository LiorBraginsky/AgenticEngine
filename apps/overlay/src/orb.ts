/**
 * The orb window: the palette's orb, hanging over its top corner and sticking out past the
 * palette's frame (which a view inside the palette window cannot do). It only draws: the palette
 * window places it, shows and hides it (palette/corner-orb.ts) and tells it what to show.
 */
import { listen } from "@tauri-apps/api/event";
import { applyTheme } from "./ui/ds.js";
import { EV_ORB_STATE, parseOrbState } from "./palette/corner-orb.js";
import { EV_PRESENCE_LEVEL, EV_PRESENCE_PREF, parsePresenceLevel } from "./presence/events.js";
import { getPresencePref, parsePresencePref } from "./presence/prefs.js";
import { mountPresence } from "./presence/render.js";

applyTheme("system");
const host = document.getElementById("orb-host");
if (host === null) throw new Error("orb.html has no #orb-host");
const presence = mountPresence(host, getPresencePref(localStorage), "lg");

void listen<unknown>(EV_ORB_STATE, (event) => {
  const state = parseOrbState(event.payload);
  if (state === undefined) return;
  presence.update({ state, label: "", elapsedMs: 0 });
  presence.wake(); // told its state on every show: draw now, not after the hidden-poll wait
});
void listen<unknown>(EV_PRESENCE_LEVEL, (event) => {
  const v = parsePresenceLevel(event.payload);
  if (v !== undefined) presence.setLevel(v);
});
void listen<unknown>(EV_PRESENCE_PREF, (event) => presence.setPref(parsePresencePref(event.payload)));
