use mac_windows::window::Holds;

pub trait Field {
    fn holds(&self) -> Holds;
    fn same(&self, other: &Self) -> bool;
}

struct Draft<F> {
    field: F,
    window: F,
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

pub struct Drafts<F>(Vec<Draft<F>>);

impl<F: Field> Drafts<F> {
    pub fn new() -> Self {
        Drafts(Vec::new())
    }

    pub fn wrote(&mut self, field: F, window: F, page: Option<F>, is_document: bool) {
        self.0.retain(|d| !d.field.same(&field));
        let readable = field.holds() != Holds::Nothing;
        self.0.push(Draft { field, window, page, is_document, readable, taken: false });
    }

    pub fn taken(&mut self, field: &F) {
        for d in self.0.iter_mut().filter(|d| d.field.same(field)) {
            d.taken = true;
        }
    }

    pub fn wait_at(&mut self, place: &Place<F>) -> bool {
        self.0.retain(|d| match d.field.holds() {
            Holds::Text | Holds::Silent => true,
            Holds::Nothing => d.taken || !d.readable,
            Holds::Blank => d.taken,
            Holds::Gone => false,
        });
        let here = |d: &Draft<F>| d.page.as_ref().zip(place.page).map_or(true, |(a, b)| a.same(b)) && !(d.is_document && place.in_toolbar);
        self.0.iter().any(|d| d.window.same(place.window) && here(d))
    }

    pub fn allowed_in(&mut self, window: &F) {
        self.0.retain(|d| d.readable || !d.window.same(window));
        for d in self.0.iter_mut().filter(|d| d.window.same(window)) {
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
            drafts.wrote(fake("field"), window.clone(), None, is_document);
            assert_eq!(drafts.wait_at(&Place { window: &window, page: None, in_toolbar }), expected);
        }
    }

    #[test]
    fn a_draft_waits_until_its_field_is_empty_or_gone_also_after_an_allowed_press() {
        for end in [Holds::Blank, Holds::Gone, Holds::Nothing] {
            let (field, window) = (fake("field"), fake("window"));
            let mut drafts = Drafts::new();
            assert!(!waits(&mut drafts, &window, None));
            drafts.wrote(field.clone(), window.clone(), None, false);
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
        drafts.wrote(field, window.clone(), None, false);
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
        drafts.wrote(field.clone(), window.clone(), None, false);
        drafts.taken(&field);
        field.1.set(Holds::Blank);
        assert!(waits(&mut drafts, &window, None));
        drafts.allowed_in(&window);
        assert!(!waits(&mut drafts, &window, None));
    }

    #[test]
    fn a_draft_waits_only_in_its_own_window_and_page() {
        let mut drafts = Drafts::new();
        drafts.wrote(fake("field"), fake("window"), Some(fake("page")), false);
        assert!(waits(&mut drafts, &fake("window"), Some(&fake("page"))));
        assert!(waits(&mut drafts, &fake("window"), None));
        assert!(!waits(&mut drafts, &fake("window"), Some(&fake("other page"))));
        assert!(!waits(&mut drafts, &fake("other window"), Some(&fake("page"))));
    }
}
