import { emitTo, listen } from "@tauri-apps/api/event";
import type { OrbPose } from "../presence/avatar/pose.js";
import { background } from "../lifecycle/background.js";
import { EV_ORB_STATE, ORB_LABEL, type CornerOrbDeps } from "./corner-orb.js";

const EV_POSE_ASK = "orb-pose-ask";
const EV_POSE = "orb-pose";
const MAIN_LABEL = "main";
const REPLY_MS = 200;
const MAX_NUMBERS = 128;

export function parseOrbPose(raw: unknown): OrbPose | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const { at, values } = raw as { at?: unknown; values?: unknown };
  if (typeof at !== "number" || !Number.isFinite(at) || !Array.isArray(values) || values.length > MAX_NUMBERS) return undefined;
  const numbers = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return numbers.length === values.length ? { at, values: numbers } : undefined;
}

export function createPoseAsker(ask: (id: number) => void, waitMs = REPLY_MS): { ask(): Promise<OrbPose | undefined>; answered(raw: unknown): void } {
  let lastId = 0;
  const waiting = new Map<number, (pose: OrbPose | undefined) => void>();
  return {
    ask() {
      const id = ++lastId;
      return new Promise((resolve) => {
        const done = (pose: OrbPose | undefined): void => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(pose);
        };
        const timer = setTimeout(() => done(undefined), waitMs);
        waiting.set(id, done);
        ask(id);
      });
    },
    answered(raw) {
      if (raw === null || typeof raw !== "object") return;
      const { id, pose } = raw as { id?: unknown; pose?: unknown };
      if (typeof id === "number") waiting.get(id)?.(parseOrbPose(pose));
    },
  };
}

export function orbWindowLink(): Pick<CornerOrbDeps, "send" | "pose"> {
  const asker = createPoseAsker((id) => { emitTo(ORB_LABEL, EV_POSE_ASK, { id }).catch(() => {}); });
  background(listen<unknown>(EV_POSE, (event) => asker.answered(event.payload)), "palette/orb-pose");
  return {
    send: (state, place, pose) => { emitTo(ORB_LABEL, EV_ORB_STATE, { state, place, pose }).catch(() => {}); },
    pose: () => asker.ask(),
  };
}

export function answerPoseAsks(pose: () => OrbPose | undefined): void {
  background(listen<unknown>(EV_POSE_ASK, (event) => {
    const id = (event.payload as { id?: unknown } | null)?.id;
    if (typeof id === "number") emitTo(MAIN_LABEL, EV_POSE, { id, pose: pose() }).catch(() => {});
  }), "orb");
}
