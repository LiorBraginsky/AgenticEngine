/** A typed "close": when a turn's end hides the window. DOM-free, no Tauri, no WebSocket. */

/**
 * The daemon ends a turn with this reason when the user asked Engine to close (the brain's
 * `end_conversation` tool on a turn with no voice turn to end; spec voice-end-conversation,
 * "Typed turns"). Same string as the daemon's SESSION_END_CLOSED_BY_REQUEST.
 */
export const CLOSED_BY_REQUEST = "closed_by_request";

/** How long the goodbye stays on screen before the window hides. */
export const CLOSE_AFTER_REPLY_MS = 1500;

/**
 * Does this turn's end close the window? Only a turn the overlay sent as typed text: a spoken
 * turn ends through `voice_end` alone (a retracted spoken turn whose brain still ran must close
 * nothing). Not while a voice session is on: hiding the window would cut it, and voice ends by
 * voice or by its hotkey.
 */
export function closesWindow(turn: { reason: string; spoken: boolean; voiceActive: boolean }): boolean {
  return turn.reason === CLOSED_BY_REQUEST && !turn.spoken && !turn.voiceActive;
}
