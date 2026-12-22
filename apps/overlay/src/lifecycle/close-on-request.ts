export const CLOSED_BY_REQUEST = "closed_by_request";

export const CLOSE_AFTER_REPLY_MS = 1500;

export function closesWindow(turn: { reason: string; spoken: boolean; voiceActive: boolean }): boolean {
  return turn.reason === CLOSED_BY_REQUEST && !turn.spoken && !turn.voiceActive;
}
