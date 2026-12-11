/** Tauri events between the main window and the widget window for speak-first cards. */
export const EV_SHOW_PROACTIVE = "show-proactive"; // main → widget : { item: OutboxItem, token } (the window is already visible)
export const EV_PROACTIVE_DROP = "proactive-drop"; // main → widget : { token } take this showing away (main retries it)
export const EV_PROACTIVE_CLOSED = "proactive-closed"; // widget → main : { token, requeue } the card is gone; requeue: not by the user (a turn drew over it)
export const EV_PROACTIVE_SHOWN = "proactive-shown"; // widget → main : { token } the card is on screen
export const EV_PROACTIVE_REFUSED = "proactive-refused"; // widget → main : { token } busy (onboarding): show later
export const EV_PROACTIVE_ACTION = "proactive-action"; // widget → main : { req, action } run the card's action in the palette
export const EV_PROACTIVE_ACTION_DONE = "proactive-action-done"; // main → widget : { req, ok }
