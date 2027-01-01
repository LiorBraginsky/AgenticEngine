use mac_windows::window::Holds;

pub trait Field {
    fn holds(&self) -> Holds;
    fn value(&self) -> Option<String>;
    fn is_gone(&self) -> bool;
    fn same(&self, other: &Self) -> bool;
}

struct Draft<F> {
    field: F,
    window: Option<F>,
    page: Option<F>,
    is_document: bool,
    readable: bool,
    taken: bool,
}

pub struct Place<'a, F> {
    pub window: &'a F,
    pub page: Option<&'a F>,
    pub in_toolbar: bool,
}

pub struct Drafts<F> {
    waiting: Vec<Draft<F>>,
    lost: Vec<Lost<F>>,
}

struct Lost<F> {
    field: F,
    window: F,
    before: Option<String>,
    refused: Vec<F>,
}

impl<F: Field> Draft<F> {
    fn is_in(&self, window: &F) -> bool {
        self.window.as_ref().map_or(true, |w| w.same(window))
    }

    fn may_wait_elsewhere(&self) -> bool {
        self.taken && [&self.window, &self.page].into_iter().flatten().all(|place| !place.is_gone())
    }
}

impl<F: Field> Lost<F> {
    fn is_still_lost(&self) -> bool {
        match self.field.value() {
            Some(now) => now.trim().is_empty() || self.before.as_ref() == Some(&now),
            None => self.field.holds() == Holds::Silent,
        }
    }
}

impl<F: Field> Drafts<F> {
    pub fn new() -> Self {
        Drafts { waiting: Vec::new(), lost: Vec::new() }
    }

    pub fn wrote(&mut self, field: F, window: Option<F>, page: Option<F>, is_document: bool) {
        self.waiting.retain(|d| !d.field.same(&field));
        let readable = field.holds() != Holds::Nothing;
        self.waiting.push(Draft { field, window, page, is_document, readable, taken: false });
    }

    pub fn is_not_seen(&mut self, field: F, window: F, before: Option<String>) {
        self.is_seen(&field);
        self.lost.push(Lost { field, window, before, refused: Vec::new() });
    }

    pub fn is_seen(&mut self, field: &F) {
        self.lost.retain(|lost| !lost.field.same(field));
    }

    pub fn may_send_nothing(&mut self, window: &F, pressed: F) -> bool {
        self.lost.retain(|lost| lost.is_still_lost());
        let Some(lost) = self.lost.iter_mut().find(|lost| lost.window.same(window) && !lost.refused.iter().any(|e| e.same(&pressed))) else { return false };
        lost.refused.push(pressed);
        true
    }

    pub fn taken(&mut self, field: &F) {
        for d in self.waiting.iter_mut().filter(|d| d.field.same(field)) {
            d.taken = true;
        }
    }

    pub fn wait_at(&mut self, place: &Place<F>) -> bool {
        self.waiting.retain(|d| match d.field.holds() {
            Holds::Text | Holds::Silent => true,
            Holds::Nothing => d.taken || !d.readable,
            Holds::Blank => d.taken,
            Holds::Gone => d.may_wait_elsewhere(),
        });
        let here = |d: &Draft<F>| d.page.as_ref().zip(place.page).map_or(true, |(a, b)| a.same(b)) && !(d.is_document && place.in_toolbar);
        self.waiting.iter().any(|d| d.is_in(place.window) && here(d))
    }

    pub fn allowed_in(&mut self, window: &F) {
        self.lost.retain(|lost| !lost.window.same(window));
        self.waiting.retain(|d| d.readable || !d.is_in(window));
        for d in self.waiting.iter_mut().filter(|d| d.is_in(window)) {
            d.taken = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::Cell, rc::Rc};

    use super::*;

    #[derive(Clone)]
    struct Fake(&'static str, Rc<Cell<Holds>>);

    impl Field for Fake {
        fn holds(&self) -> Holds {
            self.1.get()
        }
        fn value(&self) -> Option<String> {
            match self.1.get() {
                Holds::Text => Some("text".into()),
                Holds::Blank => Some(String::new()),
                _ => None,
            }
        }
        fn is_gone(&self) -> bool {
            self.1.get() == Holds::Gone
        }
        fn same(&self, other: &Self) -> bool {
            self.0 == other.0
        }
    }

    fn fake(name: &'static str) -> Fake {
        Fake(name, Rc::new(Cell::new(Holds::Text)))
    }

    fn waits(drafts: &mut Drafts<Fake>, window: &Fake, page: Option<&Fake>) -> bool {
        drafts.wait_at(&Place { window, page, in_toolbar: false })
    }

    #[test]
    fn what_is_written_in_a_document_does_not_hold_the_toolbar_of_its_app() {
        let window = fake("window");
        for (is_document, in_toolbar, expected) in [(true, true, false), (true, false, true), (false, true, true)] {
            let mut drafts = Drafts::new();
            drafts.wrote(fake("field"), Some(window.clone()), None, is_document);
            assert_eq!(drafts.wait_at(&Place { window: &window, page: None, in_toolbar }), expected);
        }
    }

    #[test]
    fn a_draft_waits_until_its_field_is_empty_or_gone_also_after_an_allowed_press() {
        for end in [Holds::Blank, Holds::Gone, Holds::Nothing] {
            let (field, window) = (fake("field"), fake("window"));
            let mut drafts = Drafts::new();
            assert!(!waits(&mut drafts, &window, None));
            drafts.wrote(field.clone(), Some(window.clone()), None, false);
            assert!(waits(&mut drafts, &window, None));
            drafts.allowed_in(&window);
            assert!(waits(&mut drafts, &window, None));
            field.1.set(Holds::Silent);
            assert!(waits(&mut drafts, &window, None));
            field.1.set(end);
            assert!(!waits(&mut drafts, &window, None), "{end:?}");
            field.1.set(Holds::Text);
            assert!(!waits(&mut drafts, &window, None), "{end:?}");
        }
    }

    #[test]
    fn a_field_that_never_tells_its_text_waits_until_a_press_is_allowed() {
        let (field, window) = (fake("field"), fake("window"));
        field.1.set(Holds::Nothing);
        let mut drafts = Drafts::new();
        drafts.wrote(field, Some(window.clone()), None, false);
        assert!(waits(&mut drafts, &window, None));
        drafts.allowed_in(&fake("other"));
        assert!(waits(&mut drafts, &window, None));
        drafts.allowed_in(&window);
        assert!(!waits(&mut drafts, &window, None));
    }

    #[test]
    fn a_field_that_took_its_text_and_looks_empty_waits_until_a_press_is_allowed() {
        let (field, window) = (fake("recipient"), fake("window"));
        let mut drafts = Drafts::new();
        drafts.wrote(field.clone(), Some(window.clone()), None, false);
        drafts.taken(&field);
        for looks in [Holds::Blank, Holds::Gone] {
            field.1.set(looks);
            assert!(waits(&mut drafts, &window, None), "{looks:?}");
        }
        drafts.allowed_in(&window);
        assert!(!waits(&mut drafts, &window, None));
    }

    #[test]
    fn a_taken_field_no_longer_waits_when_its_window_is_gone() {
        let (field, window) = (fake("recipient"), fake("window"));
        let mut drafts = Drafts::new();
        drafts.wrote(field.clone(), Some(window.clone()), None, false);
        drafts.taken(&field);
        field.1.set(Holds::Gone);
        window.1.set(Holds::Gone);
        assert!(!waits(&mut drafts, &window, None));
    }

    #[test]
    fn a_draft_whose_window_was_not_told_waits_everywhere() {
        let mut drafts = Drafts::new();
        drafts.wrote(fake("field"), None, None, false);
        assert!(waits(&mut drafts, &fake("window"), None));
        assert!(waits(&mut drafts, &fake("other window"), Some(&fake("page"))));
    }

    #[test]
    fn a_draft_waits_only_in_its_own_window_and_page() {
        let mut drafts = Drafts::new();
        drafts.wrote(fake("field"), Some(fake("window")), Some(fake("page")), false);
        assert!(waits(&mut drafts, &fake("window"), Some(&fake("page"))));
        assert!(waits(&mut drafts, &fake("window"), None));
        assert!(!waits(&mut drafts, &fake("window"), Some(&fake("other page"))));
        assert!(!waits(&mut drafts, &fake("other window"), Some(&fake("page"))));
    }

    fn lost(holds: Holds, before: Option<&str>) -> (Drafts<Fake>, Fake, Fake) {
        let (field, window, mut drafts) = (fake("field"), fake("window"), Drafts::new());
        field.1.set(holds);
        drafts.is_not_seen(field.clone(), window.clone(), before.map(String::from));
        (drafts, field, window)
    }

    #[test]
    fn a_press_is_refused_once_for_each_button_while_the_typed_text_is_not_in_its_field() {
        for (holds, before) in [(Holds::Blank, Some("")), (Holds::Blank, None), (Holds::Text, Some("text")), (Holds::Silent, None)] {
            let (mut drafts, _, window) = lost(holds, before);
            assert!(!drafts.may_send_nothing(&fake("other window"), fake("send")), "{holds:?}");
            assert!(drafts.may_send_nothing(&window, fake("attach")), "{holds:?}");
            assert!(drafts.may_send_nothing(&window, fake("send")), "{holds:?}");
            assert!(!drafts.may_send_nothing(&window, fake("send")), "{holds:?}");
        }
    }

    #[test]
    fn a_press_goes_on_when_the_text_came_late_or_its_field_never_tells() {
        for (holds, before) in [(Holds::Text, Some("")), (Holds::Text, None), (Holds::Nothing, None), (Holds::Gone, Some(""))] {
            let (mut drafts, _, window) = lost(holds, before);
            assert!(!drafts.may_send_nothing(&window, fake("send")), "{holds:?}");
        }
    }

    #[test]
    fn a_lost_text_is_forgotten_when_its_own_field_shows_text_or_something_was_sent() {
        let (mut drafts, field, window) = lost(Holds::Blank, Some(""));
        drafts.wrote(fake("subject"), Some(window.clone()), None, false);
        drafts.is_seen(&fake("subject"));
        assert!(drafts.may_send_nothing(&window, fake("send")));
        drafts.is_seen(&field);
        assert!(!drafts.may_send_nothing(&window, fake("other send")));
        let (mut drafts, _, window) = lost(Holds::Blank, Some(""));
        drafts.allowed_in(&window);
        assert!(!drafts.may_send_nothing(&window, fake("send")));
    }
}
