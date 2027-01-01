use std::borrow::Cow;

use super::pressing::click;
use super::*;
use crate::listing::{arrived, is_own_field, is_typed_already, only_goes_to_the_web, same_text, Arrived, MANY_LINES};

const PASSWORD: &str = "AXSecureTextField";
const FOCUS_WAIT: Duration = Duration::from_millis(600);
const ARRIVES_WITHIN: Duration = Duration::from_millis(400);
const IS_WRITING: &str = "Nothing was done. The user is writing in another window right now, and the app would take the keyboard away from them: wait for what they say.";
const NO_KEYBOARD: &str = "Nothing was done. The app did not take the keyboard, so no text would reach it: ask the user to click its window, then go on.";
const NOT_SEEN: &str = "The keys were sent, but the field does not show the text: most likely it did not arrive. Send nothing and do not say that it is written. Look at the window below before you type again: if the text is there, go on; if not, type it once more, and if that does not help, tell the user.";
const TAKEN: &str = "Typed, and Tab was pressed so that the field takes it. The app may have chosen a suggestion: check that it is exactly the one the user meant before you go on.";
const TAKEN_AS_IS: &str = "The text was in the field already, so nothing was typed; Tab was pressed so that the field takes it. Check that it took exactly the one the user meant before you go on.";

fn has_keyboard(pid: i32) -> bool {
    Element::app(pid).may_be_on("AXFrontmost")
}

fn is_written_in(app: &Element) -> bool {
    app.get("AXFocusedUIElement").and_then(as_element).is_some_and(|field| takes_text(&field.kind().role) && matches!(field.holds("AXValue"), Holds::Text | Holds::Silent))
}

pub(super) fn in_field<'a>(text: &'a str, role: &str, is_own: bool) -> Cow<'a, str> {
    if role == MANY_LINES && is_own { text.into() } else { text.replace("\r\n", " ").replace(['\n', '\r'], " ").into() }
}

impl Hands {
    pub(super) fn type_text(&self, target: &Target, text: &str, replace: bool, take: bool, this: &mut ThisCall) -> Done {
        let held = self.held(target, this)?;
        if held.node.role == PASSWORD {
            return failed("password_field", "Nothing was typed. This is a password field: ask the user to type it.");
        }
        let pid = held.sight.front.pid;
        self.touches(&held, this);
        self.focus(&held)?;
        let line = held.element.lineage();
        let is_own = line.as_ref().is_some_and(|l| is_own_field(&l.above));
        let text = &*in_field(text, &held.node.role, is_own);
        self.in_time()?;
        let before = held.element.text("AXValue");
        let is_there = take && !replace && before.as_ref().is_some_and(|v| is_typed_already(v, text));
        if !is_there {
            if !self.has_focus(&held) {
                return failed("no_cursor", "Nothing was typed. The field lost the cursor.");
            }
            if replace {
                input::select_all(pid);
            }
            input::type_text(pid, text);
        }
        let seen_now = || if is_there { Arrived::There } else { arrived(before.as_deref(), held.element.text("AXValue").as_deref(), text, replace) };
        let mut seen = Arrived::Unsure;
        wait_until(ARRIVES_WITHIN, || {
            seen = seen_now();
            seen == Arrived::There
        });
        if !line.as_ref().is_some_and(|l| only_looks_up(&l.own, &l.above)) {
            let window = line.as_ref().and_then(Lineage::window);
            let is_document = held.node.role == MANY_LINES && is_own && window.and_then(|w| w.text("AXDocument")).is_some_and(|d| d.starts_with("file:"));
            self.written.borrow_mut().wrote(held.element.clone(), window.cloned(), line.as_ref().and_then(Lineage::page).cloned(), is_document);
        }
        if seen == Arrived::There {
            self.written.borrow_mut().is_seen(held.element);
        } else {
            let window = line.as_ref().and_then(Lineage::window).unwrap_or(held.sight.window());
            self.written.borrow_mut().is_not_seen(held.element.clone(), window.clone(), before.clone());
        }
        if seen == Arrived::NotSeen {
            return Ok(Did::Unsure(NOT_SEEN, pid));
        }
        let there = seen == Arrived::There;
        if take {
            if !there || held.node.role == MANY_LINES || !self.has_focus(&held) {
                return Ok(Did::Unsure("Typed, but the field was not asked to take it: it is a field of several lines, lost the cursor, or does not show the text. Check what is in it.", pid));
            }
            input::tab(pid);
            self.written.borrow_mut().taken(held.element);
            return Ok(Did::Unsure(if is_there { TAKEN_AS_IS } else { TAKEN }, pid));
        }
        if !there {
            return Ok(Did::Unsure("Typed, but it cannot be confirmed that the text is in the field: check it.", pid));
        }
        Ok(Did::Acted("Typed. The text is in the field; nothing was sent. If the user asked to send it, call press_enter_final or press_final now: Engine asks them if that is needed. Never ask with words instead.", pid))
    }

    pub(super) fn press_enter(&self, target: &Target, shown: Option<&str>, this: &mut ThisCall) -> Done {
        let held = self.held(target, this)?;
        if held.node.role == PASSWORD {
            return failed("password_field", "Nothing was pressed. This is a password field: the user has to do this step.");
        }
        self.touches(&held, this);
        let line = held.element.lineage();
        if shown.is_none() && !line.as_ref().is_some_and(|l| only_looks_up(&l.own, &l.above)) {
            return failed("may_send", "Nothing was pressed. Enter in this field may send something: use press_enter_final. If the field only has to take what is typed, such as a recipient, call type_text again with the same text and take: it is not typed twice.");
        }
        self.focus(&held)?;
        let typed = held.element.text("AXValue").ok_or_else(|| Failed::new("unreadable", "Nothing was pressed. The field does not tell what is in it: the user has to press Enter."))?;
        match shown {
            Some(text) if !same_text(text, &typed) => {
                return if typed.chars().count() > MAX_SHOWN { failed("too_long", "Nothing was pressed. The text is too long to show on a card: the user has to press Enter.") } else { failed("text_changed", format!("Nothing was pressed. The field holds another text than the one given here. It holds: {typed:?}")) };
            }
            None if !only_goes_to_the_web(&typed) => return failed("not_the_web", "Nothing was pressed. The field is empty, or holds something else than a web address or words to search for."),
            _ => {}
        }
        if !held.sight.is_in_front(&self.ignored) || !self.has_focus(&held) {
            return failed("no_cursor", "Nothing was pressed. The field lost the cursor.");
        }
        self.in_time()?;
        self.written.borrow_mut().is_seen(held.element);
        let pid = held.sight.front.pid;
        input::enter(pid);
        if shown.is_some() {
            self.written.borrow_mut().allowed_in(line.as_ref().and_then(Lineage::window).unwrap_or(held.sight.window()));
        }
        Ok(Did::Acted("Enter is pressed. Look at what changed before you say that it worked.", pid))
    }

    fn focus(&self, held: &Held) -> Result<(), Failed> {
        let is_field = takes_text(&held.element.kind().role) || held.element.get("AXHighestEditableAncestor").and_then(as_element).is_some_and(|e| e.is(held.element));
        if !is_field {
            return failed("not_a_field", "Nothing was done. This is not a field that takes text: take the id of a text field.");
        }
        self.take_keyboard(held)?;
        if self.has_focus(held) {
            return Ok(());
        }
        held.element.turn_on("AXFocused");
        if wait_until(FOCUS_WAIT, || self.has_focus(held)) {
            return Ok(());
        }
        click(held, &self.rect(held)?)?;
        if wait_until(FOCUS_WAIT, || self.has_focus(held)) { Ok(()) } else { failed("no_cursor", "Nothing was done. The field did not take the cursor.") }
    }

    fn take_keyboard(&self, held: &Held) -> Result<(), Failed> {
        let pid = held.sight.front.pid;
        if has_keyboard(pid) {
            return Ok(());
        }
        let used = Element::whole_screen().get("AXFocusedApplication").and_then(as_element);
        if used.is_some_and(|app| app.pid() != Some(pid) && is_written_in(&app)) || self.ignored.iter().any(|engine| has_keyboard(*engine) && is_written_in(&Element::app(*engine))) {
            return failed("user_is_writing", IS_WRITING);
        }
        let there = || has_keyboard(pid) && held.sight.is_in_front(&self.ignored);
        if comes_forward(pid, Some(held.sight.window()), there) { Ok(()) } else { failed("no_keyboard", NO_KEYBOARD) }
    }

    fn has_focus(&self, held: &Held) -> bool {
        if !has_keyboard(held.sight.front.pid) {
            return false;
        }
        let Some(focused) = Element::app(held.sight.front.pid).get("AXFocusedUIElement").and_then(as_element) else { return false };
        if focused.text("AXSubrole").as_deref() == Some(PASSWORD) {
            return false;
        }
        let same = |a: Rect, b: Rect| a.close_to(&b, SAME_FIELD) || a.meet(&b).is_some_and(|m| m.close_to(&a, SAME_FIELD));
        focused.rect().zip(held.element.rect()).is_some_and(|(a, b)| same(a, b))
    }
}
