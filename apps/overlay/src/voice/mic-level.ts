const FULL_SCALE = 32_768;
const SILENCE_DB = -100;
const FLOOR_START_DB = -50;
const FLOOR_MIN_DB = -60;
const FLOOR_MAX_DB = -35;
const FLOOR_FALL = 0.3;
const FLOOR_RISE_DB = 0.08;
const GATE_ABOVE_FLOOR_DB = 8;
const LOUD_DB = -16;

function loudnessDb(frame: Int16Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;
  const rms = Math.sqrt(sum / Math.max(1, frame.length)) / FULL_SCALE;
  return rms > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(rms)) : SILENCE_DB;
}

export function createMicLevel(): (frame: Int16Array) => number {
  let floor = FLOOR_START_DB;
  return (frame) => {
    const db = loudnessDb(frame);
    const next = db < floor ? floor + (db - floor) * FLOOR_FALL : Math.min(db, floor + FLOOR_RISE_DB);
    floor = Math.min(FLOOR_MAX_DB, Math.max(FLOOR_MIN_DB, next));
    const gate = floor + GATE_ABOVE_FLOOR_DB;
    return Math.min(1, Math.max(0, (db - gate) / (LOUD_DB - gate)));
  };
}
