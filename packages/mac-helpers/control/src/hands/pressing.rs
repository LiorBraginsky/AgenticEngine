use mac_windows::accessibility::Performed;

use super::*;
use crate::calls::Direction;
use crate::drafts::Place as Spot;
use crate::listing::{hold, is_in_page, Around, Hold};
use crate::second_look::{clickable_between, looks_final};

const FRAME_GOES: Duration = Duration::from_millis(600);
const PAGE_SHARE: f64 = 0.8;
const HIDDEN: &str = "Nothing was done. Another window lies over this element: ask the user to move it, then call read_window again.";
const NOTHING_WRITTEN: &str = "Nothing was pressed. The text typed last is not in its field, so this press could send an empty message or an old one. Look at the window and type the text again if it is not there. If this press has nothing to do with that text, or the window does show it, press again.";
const FILE_PANELS: [&str; 2] = ["open-panel", "save-panel"];

fn is_on_top(held: &Held, rect: &Rect) -> bool {
    Element::whole_screen().at(rect.x + rect.w / 2.0, rect.y + rect.h / 2.0).is_some_and(|e| e.belongs_to(held.sight.front.pid))
}

fn reachable(held: &Held, rect: &Rect) -> Result<(), Failed> {
    tell_place(None);
    if wait_until(FRAME_GOES, || is_on_top(held, rect)) { Ok(()) } else { failed("covered", HIDDEN) }
}

pub(super) fn click(held: &Held, rect: &Rect) -> Result<(), Failed> {
    let place = held.element.rect();
    tell_place(None);
    if !wait_until(FRAME_GOES, || is_on_top(held, rect) && !clickable_between(held.element, rect)) {
        if !is_on_top(held, rect) {
            return failed("covered", HIDDEN);
        }
        return failed("another_part", "Nothing was pressed. Another button or link lies in the middle of this element: take that one by its own id.");
    }
    if held.element.rect() != place {
        return Err(changed());
    }
    input::click(rect);
    Ok(())
}

fn text_at_cursor_in_page(pid: i32) -> bool {
    let app = Element::app(pid);
    let Some(field) = app.get("AXFocusedUIElement").and_then(as_element) else { return app.holds("AXFocusedUIElement") == Holds::Silent };
    let Some(Lineage { own, above, .. }) = field.lineage() else { return true };
    takes_text(&own.role) && is_in_page(&above) && !only_looks_up(&own, &above) && matches!(field.holds("AXValue"), Holds::Text | Holds::Silent)
}

impl Hands {
    fn hold(&self, held: &Held, line: &Lineage) -> Hold {
        let element = held.element;
        let leaves = |e: &Element| ["AXCancelButton", "AXCloseButton"].iter().filter_map(|b| e.get(b).and_then(as_element)).any(|b| b.is(element));
        let above = &line.above;
        let panel = line.each().find(|(_, k)| ["AXSheet", "AXWindow"].contains(&k.role.as_str())).and_then(|(e, _)| e.text("AXIdentifier"));
        if panel.is_some_and(|id| FILE_PANELS.contains(&id.as_str())) || line.parents.iter().any(leaves) {
            return Hold::Free;
        }
        let around = Around {
            written: self.written.borrow_mut().wait_at(&Spot { window: line.window().unwrap_or(held.sight.window()), page: line.page(), in_toolbar: above.iter().any(|k| k.role == "AXToolbar") }),
            at_cursor: is_in_page(above) && !element.has("AXExpanded") && text_at_cursor_in_page(held.sight.front.pid),
            asked: line.each().any(|(e, k)| k.subrole == "AXDialog" && e.may_be_on("AXModal")),
            pressable: line.each().take_while(|(_, k)| !["AXWebArea", "AXWindow"].contains(&k.role.as_str())).any(|(e, _)| e.may("AXPress")),
        };
        hold(&line.own, above, &around)
    }

    pub(super) fn press(&self, target: &Target, how: Press, this: &mut ThisCall) -> Done {
        let held = self.held(target, this)?;
        self.touches(&held, this);
        let line = held.element.lineage();
        let hold = match &line {
            _ if how == Press::Allowed => Hold::Free,
            Some(line) => self.hold(&held, line),
            None => return failed("unknown_place", "Nothing was pressed. The app did not tell in time what this element belongs to. Call read_window and try once more; if it stays so, use press_final."),
        };
        if hold == Hold::Asks {
            return failed("may_send", "Nothing was pressed. Text is waiting in a field, so this press may send it: use press_final.");
        }
        let rect = self.rect(&held)?;
        if how == Press::Checked || hold == Hold::Looks || (how == Press::Asked && line.as_ref().is_some_and(|line| looks_final(held.element, line))) {
            let look = line.as_ref().and_then(|line| look_at(held.element, line, &target.app, false, &self.ignored)).map(|seen| seen.look);
            let same = how == Press::Checked && self.looked.take().is_some_and(|(element, seen)| element.is(held.element) && look.as_ref() == Some(&seen));
            if !same {
                self.looked.replace(look.clone().filter(|_| how == Press::Asked).map(|look| (held.element.clone(), look)));
                this.look = look.filter(|_| how == Press::Asked);
                return failed("second_look", "Nothing was pressed. This press may do something that cannot be taken back: use press_final.");
            }
        }
        let window = line.as_ref().and_then(Lineage::window).unwrap_or(held.sight.window());
        if (how == Press::Allowed || held.node.role == "AXButton") && self.written.borrow_mut().may_send_nothing(window, held.element.clone()) {
            return failed("nothing_written", NOTHING_WRITTEN);
        }
        self.in_time()?;
        let pressed = if held.node.role == "paragraph" || !held.element.can("AXPress") { Performed::Unsupported } else { held.element.perform("AXPress") };
        if pressed == Performed::Unsupported {
            click(&held, &rect)?;
        }
        if how == Press::Allowed {
            self.written.borrow_mut().allowed_in(line.as_ref().and_then(Lineage::window).unwrap_or(held.sight.window()));
        }
        if pressed == Performed::Unsure {
            return Ok(Did::Unsure("It may have been pressed: the app did not answer in time. Do not press it again unless the window shows that nothing has changed.", held.sight.front.pid));
        }
        Ok(Did::Acted("Pressed. Look at what changed before you say that it worked.", held.sight.front.pid))
    }

    pub(super) fn scroll(&self, target: &Target, direction: Direction, pages: u32, this: &ThisCall) -> Done {
        let held = self.held(target, this)?;
        let rect = self.rect(&held)?;
        let view = held.sight.window().rect().map_or(rect.h, |w| w.h) * PAGE_SHARE;
        let pixels = if direction == Direction::Down { -view } else { view };
        reachable(&held, &rect)?;
        self.in_time()?;
        input::wheel(&rect, pixels as i32, pages);
        Ok(Did::Acted("Scrolled.", held.sight.front.pid))
    }
}
