use super::*;
use crate::second_look::Looked;

const ANOTHER_PLACE: &str = "Nothing was sent. The window no longer shows the chat that the user allowed: call read_window, and send again only if it is the right one.";

impl Hands {
    pub(super) fn look_final(&self, target: &Target, by_enter: bool) -> Done {
        let held = self.held(target)?;
        self.touches(&held);
        let line = held.element.lineage().ok_or_else(changed)?;
        let Looked { look, lines, holds } = look_at(held.element, &line, &target.app, by_enter, &self.ignored).ok_or_else(changed)?;
        self.look.replace(Some(look));
        self.lines.replace(lines);
        self.holds.replace(holds);
        Ok(Did::Said("Looked.".into()))
    }

    pub(super) fn press_same_place(&self, target: &Target, text: Option<&str>, place: &str) -> Done {
        let held = self.held(target)?;
        let lines = held.element.lineage().and_then(|above| look_at(held.element, &above, &target.app, text.is_some(), &self.ignored)).map(|seen| seen.lines);
        if !lines.is_some_and(|lines| lines.iter().any(|l| l.id == place)) {
            return failed("another_place", ANOTHER_PLACE);
        }
        if text.is_some() { self.press_enter(target, text) } else { self.press(target, Press::Allowed) }
    }
}
