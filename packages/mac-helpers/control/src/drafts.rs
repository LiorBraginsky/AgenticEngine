use mac_windows::window::Holds;

pub trait Field {
    fn holds(&self) -> Holds;
    fn same(&self, other: &Self) -> bool;
}

struct Draft<F> {
    field: F,
    window: F,
    page: Option<F>,
    readable: bool,
}

pub struct Drafts<F>(Vec<Draft<F>>);

impl<F: Field> Drafts<F> {
    pub fn new() -> Self {
        Drafts(Vec::new())
    }

    pub fn wrote(&mut self, field: F, window: F, page: Option<F>) {
        self.0.retain(|d| !d.field.same(&field));
        let readable = field.holds() != Holds::Nothing;
        self.0.push(Draft { field, window, page, readable });
    }

    pub fn wait_in(&mut self, window: &F, page: Option<&F>) -> bool {
        self.0.retain(|d| match d.field.holds() {
            Holds::Text | Holds::Silent => true,
            Holds::Nothing => !d.readable,
            Holds::Blank | Holds::Gone => false,
        });
        let here = |d: &Draft<F>| d.page.as_ref().zip(page).map_or(true, |(a, b)| a.same(b));
        self.0.iter().any(|d| d.window.same(window) && here(d))
    }

    pub fn allowed_in(&mut self, window: &F) {
        self.0.retain(|d| d.readable || !d.window.same(window));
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

    #[test]
    fn a_draft_waits_until_its_field_is_empty_or_gone_also_after_an_allowed_press() {
        for end in [Holds::Blank, Holds::Gone, Holds::Nothing] {
            let (field, window) = (fake("field"), fake("window"));
            let mut drafts = Drafts::new();
            assert!(!drafts.wait_in(&window, None));
            drafts.wrote(field.clone(), window.clone(), None);
            assert!(drafts.wait_in(&window, None));
            drafts.allowed_in(&window);
            assert!(drafts.wait_in(&window, None));
            field.1.set(Holds::Silent);
            assert!(drafts.wait_in(&window, None));
            field.1.set(end);
            assert!(!drafts.wait_in(&window, None), "{end:?}");
            field.1.set(Holds::Text);
            assert!(!drafts.wait_in(&window, None), "{end:?}");
        }
    }

    #[test]
    fn a_field_that_never_tells_its_text_waits_until_a_press_is_allowed() {
        let (field, window) = (fake("field"), fake("window"));
        field.1.set(Holds::Nothing);
        let mut drafts = Drafts::new();
        drafts.wrote(field, window.clone(), None);
        assert!(drafts.wait_in(&window, None));
        drafts.allowed_in(&fake("other"));
        assert!(drafts.wait_in(&window, None));
        drafts.allowed_in(&window);
        assert!(!drafts.wait_in(&window, None));
    }

    #[test]
    fn a_draft_waits_only_in_its_own_window_and_page() {
        let mut drafts = Drafts::new();
        drafts.wrote(fake("field"), fake("window"), Some(fake("page")));
        assert!(drafts.wait_in(&fake("window"), Some(&fake("page"))));
        assert!(drafts.wait_in(&fake("window"), None));
        assert!(!drafts.wait_in(&fake("window"), Some(&fake("other page"))));
        assert!(!drafts.wait_in(&fake("other window"), Some(&fake("page"))));
    }
}
