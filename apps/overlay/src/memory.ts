import { invoke } from "@tauri-apps/api/core";
import { DAEMON_HTTP_BASE, readAuthToken } from "./daemon-auth.js";
import { createMemoryLiveness, type ShellState } from "./memory-liveness.js";
import { createMemoryController } from "./memory/controller.js";
import { sectionHosts } from "./memory/section-list.js";
import { renderBanner } from "./memory/banner.js";
import { followAppearance, showAppearance } from "./appearance/look.js";
import { getAppearance } from "./appearance/prefs.js";
import { createRitualsApi } from "./rituals/api.js";
import { ritualMarkers } from "./rituals/feed-markers.js";
import { background, noteBackgroundFailures } from "./lifecycle/background.js";
import { button } from "./ui/index.js";
import { noteEvent } from "./lifecycle/note-event.js";

noteBackgroundFailures(() => noteEvent(invoke, "background-failed"));

const THREADS_URL = `${DAEMON_HTTP_BASE}/memory/threads`;

function banner(state: ShellState): void {
  renderBanner(document.getElementById("conn-state"), state);
}

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`missing #${id}`);
  return node;
}

async function main(): Promise<void> {
  followAppearance();
  let token: string;
  try { token = await readAuthToken(); }
  catch { banner("no-token"); return; }
  if (!token) { banner("no-token"); return; }

  const rituals = createRitualsApi({ fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: () => token });
  const back = button("Memory", { kind: "plain", tight: true, icon: "back", className: "mem-back", attrs: { id: "mem-back", "aria-label": "Back to Memory", title: "Back (Esc)" } });
  back.hidden = true;
  el("mem-title").before(back);
  const hosts = sectionHosts();
  el("mem-home").after(...Object.values(hosts));
  const controller = createMemoryController({
    api: { fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token },
    markers: ritualMarkers(() => rituals.view()),
    els: { title: el("mem-title"), back, home: el("mem-home"), ...hosts },
  });
  controller.start();

  const liveness = createMemoryLiveness({
    fetchFn: (u, i) => fetch(u, i), url: THREADS_URL, token,
    onState: (state) => { banner(state); controller.onLivenessState(state); },
    intervalMs: 3000, isHidden: () => document.hidden,
  });
  liveness.start();
  const shown = (): void => { showAppearance(getAppearance(localStorage)); liveness.checkNow(); controller.onShown(); };
  window.addEventListener("focus", shown);
  document.addEventListener("visibilitychange", () => { if (document.hidden) controller.dropQuestions(); else shown(); });
}

background(main(), "memory");
