use mac_windows::geometry::shortened;
use mac_windows::reading::MAX_TEXT;

use super::*;
use crate::calls::NextPress;
use crate::page::has_no_text;
use crate::second_look::{look_at, shown_now, Looked};

const ANOTHER_PLACE: &str = "Nothing was sent. The window no longer shows the chat that the user allowed: call read_window, and send again only if it is the right one.";

const STILL_FRESH: Duration = Duration::from_millis(300);

impl Hands {
    pub(super) fn look_final(&self, target: &Target, by_enter: bool, this: &mut ThisCall) -> Done {
        let held = self.held(target, this)?;
        self.touches(&held, this);
        let line = held.element.lineage().ok_or_else(changed)?;
        let Looked { look, lines, holds } = self.looked_at(&held, &line, target, by_enter, this).ok_or_else(changed)?;
        this.look = Some(look);
        this.lines = lines;
        this.holds = holds;
        Ok(Did::Said("Looked.".into()))
    }

    pub(super) fn press_same_place(&self, target: &Target, text: Option<&str>, place: &str, this: &mut ThisCall) -> Done {
        let held = self.held(target, this)?;
        let lines = held.element.lineage().and_then(|above| self.looked_at(&held, &above, target, text.is_some(), this)).map(|seen| seen.lines);
        if !lines.is_some_and(|lines| lines.iter().any(|l| l.id == place)) {
            return failed("another_place", ANOTHER_PLACE);
        }
        if text.is_some() { self.press_enter(target, text, this) } else { self.press(target, Press::Allowed, this) }
    }

    pub(super) fn looked_at(&self, held: &Held, line: &Lineage, target: &Target, by_enter: bool, this: &mut ThisCall) -> Option<Looked> {
        let just_read = this.just_read.take().filter(|(_, at)| at.elapsed() < STILL_FRESH).map(|(shown, _)| shown);
        look_at(held.element, line, &target.app, by_enter, &just_read.or_else(|| shown_now(&self.ignored))?, None)
    }

    pub(super) fn foresee(&self, next: &NextPress, typed: &str, field: usize, app: &str, this: &mut ThisCall) -> Option<()> {
        let (mut shown, _) = this.just_read.take()?;
        let (id, n) = element_id(&next.element)?;
        let element = self.readings.iter().find(|r| r.id == id)?.sight.element(n)?;
        if !has_no_text(&shown.nodes, field) {
            return None;
        }
        shown.nodes[field].value = shortened(typed, MAX_TEXT);
        let Looked { look, lines, holds } = look_at(element, &element.lineage()?, app, next.by_enter, &shown, Some((field, typed)))?;
        tell(&foreseen(&look, &lines, holds.as_deref()));
        Some(())
    }
}
