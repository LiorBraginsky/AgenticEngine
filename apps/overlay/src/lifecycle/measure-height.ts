export const WIDGET_MIN_HEIGHT = 64;

export const MAX_HEIGHT_FRACTION = 0.65;

export function clampWidgetHeight(contentHeight: number, screenHeight: number, share = MAX_HEIGHT_FRACTION): number {
  const ceiling = Math.floor(screenHeight * share);
  return Math.min(Math.max(contentHeight, WIDGET_MIN_HEIGHT), ceiling);
}

export const APP_FRAME_MIN_HEIGHT = 40;

export function clampAppFrameHeight(requested: number, screenHeight: number, reservedPx: number): number {
  const ceiling = Math.floor(screenHeight * MAX_HEIGHT_FRACTION) - Math.max(reservedPx, 0);
  const want = Number.isFinite(requested) ? Math.ceil(requested) : APP_FRAME_MIN_HEIGHT;
  return Math.max(APP_FRAME_MIN_HEIGHT, Math.min(want, ceiling));
}
