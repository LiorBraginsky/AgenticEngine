/**
 * Dev-only gallery view for the avatar (ui-gallery.html):
 *   ?view=avatar&state=idle|listening|thinking|working|speaking|attention&mood=neutral|joyful|…
 *     &intensity=0..1&level=0..1&sizes=140,76,32,22&theme=light|dark
 * One canvas per size, all in the same state, so sizes can be compared side by side.
 */
import { ACTIVITIES, MOODS, mountAvatar, type AvatarHandle } from "./index.js";

const unit = (raw: string | null, fallback: number): number => {
  const n = Number(raw ?? "");
  return raw !== null && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
};

export function mountAvatarGallery(root: HTMLElement, params: URLSearchParams): AvatarHandle[] {
  const state = ACTIVITIES.find((s) => s === params.get("state")) ?? "idle";
  const mood = MOODS.find((m) => m === params.get("mood")) ?? "neutral";
  const theme = params.get("theme") === "light" ? "light" : "dark";
  const level = unit(params.get("level"), 0);
  const sizes = (params.get("sizes") ?? "140,76,32,22")
    .split(",")
    .map((s) => Math.round(Number(s)))
    .filter((n) => Number.isFinite(n) && n >= 8 && n <= 640);

  const row = document.createElement("div");
  row.className = "g-avatar-row";
  row.dataset.theme = theme;
  root.appendChild(row);

  const handles: AvatarHandle[] = [];
  for (const size of sizes) {
    const cell = document.createElement("figure");
    cell.className = "g-avatar-cell";
    const canvas = document.createElement("canvas");
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    const caption = document.createElement("figcaption");
    caption.textContent = `${size} px`;
    cell.append(canvas, caption);
    row.appendChild(cell);
    const handle = mountAvatar(canvas, {
      initial: state,
      theme,
      onFirstDraw: () => { cell.dataset.drawn = "true"; },
      onStop: () => { cell.dataset.drawn = "false"; },
    });
    if (handle === null) {
      caption.textContent = `${size} px: no WebGL`;
      continue;
    }
    handle.setMood(mood, unit(params.get("intensity"), 1));
    handle.setLevel(level);
    handles.push(handle);
  }
  return handles;
}
