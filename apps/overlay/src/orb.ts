import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { applyTheme } from "./ui/ds.js";
import { EV_ORB_STATE, parseOrbState } from "./palette/corner-orb.js";
import { answerPoseAsks, parseOrbPose } from "./palette/orb-pose.js";
import { EV_PRESENCE_LEVEL, EV_PRESENCE_PREF, parsePresenceLevel } from "./presence/events.js";
import { getPresencePref, parsePresencePref } from "./presence/prefs.js";
import { mountPresence } from "./presence/render.js";
import { background, noteBackgroundFailures } from "./lifecycle/background.js";
import { noteEvent } from "./lifecycle/note-event.js";

noteBackgroundFailures(() => noteEvent(invoke, "background-failed"));
applyTheme("system");
const host = document.getElementById("orb-host");
if (host === null) throw new Error("orb.html has no #orb-host");
const presence = mountPresence(host, getPresencePref(localStorage), "lg");

background(listen<unknown>(EV_ORB_STATE, (event) => {
  const told = parseOrbState(event.payload);
  if (told === undefined) return;
  host.dataset["place"] = told.place;
  presence.update({ state: told.state, label: "", elapsedMs: 0 });
  presence.paint(parseOrbPose((event.payload as { pose?: unknown }).pose));
}), "orb");
background(listen<unknown>(EV_PRESENCE_LEVEL, (event) => {
  const v = parsePresenceLevel(event.payload);
  if (v !== undefined) presence.setLevel(v);
}), "orb");
background(listen<unknown>(EV_PRESENCE_PREF, (event) => presence.setPref(parsePresencePref(event.payload))), "orb");
answerPoseAsks(() => presence.pose());
