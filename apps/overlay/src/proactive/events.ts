/** Tauri events between the main window and the widget window for speak-first cards. */
export const EV_SHOW_PROACTIVE = "show-proactive"; // main → widget : { item: OutboxItem }
export const EV_PROACTIVE_CLOSED = "proactive-closed"; // widget → main : the card is gone
export const EV_PROACTIVE_SUBMIT = "proactive-submit"; // widget → main : { text } send as a typed turn
export const EV_PROACTIVE_OPEN = "proactive-open"; // widget → main : open the palette
export const EV_PROACTIVE_SHOWN = "proactive-shown"; // widget → main : { id } the card is on screen
export const EV_PROACTIVE_REFUSED = "proactive-refused"; // widget → main : { id } busy (onboarding): show later
