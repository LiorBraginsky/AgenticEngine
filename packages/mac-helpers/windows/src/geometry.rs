use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn area(&self) -> f64 {
        self.w.max(0.0) * self.h.max(0.0)
    }

    pub fn is_empty(&self) -> bool {
        !(self.w >= 1.0 && self.h >= 1.0)
    }

    pub fn meet(&self, other: &Rect) -> Option<Rect> {
        let x = self.x.max(other.x);
        let y = self.y.max(other.y);
        let w = (self.x + self.w).min(other.x + other.w) - x;
        let h = (self.y + self.h).min(other.y + other.h) - y;
        let r = Rect { x, y, w, h };
        (!r.is_empty()).then_some(r)
    }

    pub fn join(&self, other: &Rect) -> Rect {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        Rect { x, y, w: (self.x + self.w).max(other.x + other.w) - x, h: (self.y + self.h).max(other.y + other.h) - y }
    }

    pub fn is_scrolled_out_of(&self, around: &Rect) -> bool {
        let at_edge = |start: f64, long: f64, from: f64, whole: f64| long > 0.0 && long <= SLIVER && ((start - from).abs() <= SLIVER || (start + long - from - whole).abs() <= SLIVER);
        at_edge(self.y, self.h, around.y, around.h) || at_edge(self.x, self.w, around.x, around.w)
    }

    pub fn grow(&self, by: f64) -> Rect {
        Rect { x: self.x - by, y: self.y - by, w: self.w + 2.0 * by, h: self.h + 2.0 * by }
    }

    pub fn close_to(&self, other: &Rect, by: f64) -> bool {
        [(self.x, other.x), (self.y, other.y), (self.w, other.w), (self.h, other.h)].iter().all(|(a, b)| (a - b).abs() <= by)
    }

    pub fn flipped(&self, primary_height: f64) -> Rect {
        Rect { y: primary_height - self.y - self.h, ..*self }
    }
}

pub fn union(rects: impl IntoIterator<Item = Rect>) -> Option<Rect> {
    rects.into_iter().reduce(|a, b| a.join(&b))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Side {
    Bottom,
    Top,
    Left,
    Right,
}

pub fn edges(screen: &Rect, wide: f64) -> [(Side, Rect); 4] {
    [
        (Side::Bottom, Rect { h: wide, ..*screen }),
        (Side::Top, Rect { y: screen.y + screen.h - wide, h: wide, ..*screen }),
        (Side::Left, Rect { w: wide, ..*screen }),
        (Side::Right, Rect { x: screen.x + screen.w - wide, w: wide, ..*screen }),
    ]
}

pub struct Leaf {
    pub rect: Rect,
    pub says_something: bool,
}

const MUTE_SHARE: f64 = 0.3;
const SAME_WINDOW: f64 = 3.0;
const SLIVER: f64 = 1.0;

pub fn is_blind(window: &Rect, leaves: &[Leaf]) -> bool {
    let whole = window.area();
    !leaves.iter().any(|l| l.says_something) || leaves.iter().any(|l| !l.says_something && l.rect.area() > whole * MUTE_SHARE)
}

#[derive(Debug, PartialEq)]
pub struct Paragraph {
    pub start: usize,
    pub len: usize,
    pub text: String,
}

pub fn paragraphs(text: &str, start: usize) -> Vec<Paragraph> {
    let mut at = start;
    let mut out = Vec::new();
    for line in text.split(['\n', '\r', '\u{2028}', '\u{2029}']) {
        let len = line.encode_utf16().count();
        if !line.trim().is_empty() {
            out.push(Paragraph { start: at, len, text: line.trim().to_string() });
        }
        at += len + 1;
    }
    out
}

pub fn same_page(before: &str, now: &str) -> bool {
    let page = |address: &str| address.split('#').next().unwrap_or_default().to_string();
    page(before) == page(now)
}

pub fn without_count(title: &str) -> &str {
    let is_count = |text: &str| !text.is_empty() && text.chars().all(|c| c.is_ascii_digit() || c == '+');
    let title = title.trim();
    title.strip_prefix('(').and_then(|t| t.split_once(')')).filter(|(count, _)| is_count(count)).map_or(title, |(_, rest)| rest.trim_start())
}

fn is_hidden(c: char) -> bool {
    c.is_control() || matches!(c, '\u{ad}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
}

pub fn has_hidden(text: &str) -> bool {
    text.contains(is_hidden)
}

pub fn is_blank(text: &str) -> bool {
    text.chars().all(|c| c.is_whitespace() || is_hidden(c) || c == '\u{fffc}')
}

pub fn letters(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace() && !is_hidden(*c) && *c != '\u{fffc}').collect()
}

pub fn shortened(text: &str, max: usize) -> String {
    let text = text.trim();
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

pub fn real_window(shown: &[Rect], windows: impl FnOnce() -> Vec<Rect>) -> usize {
    if shown.len() < 2 {
        return 0;
    }
    let windows = windows();
    shown.iter().position(|r| windows.iter().any(|w| w.close_to(r, SAME_WINDOW))).unwrap_or(0)
}

pub fn lies_over(small: &Rect, large: &Rect) -> bool {
    let (x, y) = (small.x + small.w / 2.0, small.y + small.h / 2.0);
    small.area() < large.area() && (large.x..large.x + large.w).contains(&x) && (large.y..large.y + large.h).contains(&y)
}

pub fn main_under(shown: &[Rect], top: usize, main: impl FnOnce() -> Option<Rect>) -> usize {
    if top + 1 >= shown.len() {
        return top;
    }
    let Some(main) = main().filter(|m| !m.close_to(&shown[top], SAME_WINDOW)) else { return top };
    (top + 1..shown.len()).find(|i| shown[*i].close_to(&main, SAME_WINDOW) && lies_over(&shown[top], &shown[*i])).unwrap_or(top)
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn r(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn the_light_at_the_edge_covers_only_thin_strips() {
        let screen = r(100.0, 50.0, 1500.0, 1000.0);
        let strips = edges(&screen, 26.0);
        assert!(strips.iter().all(|(_, s)| s.meet(&screen) == Some(*s)));
        assert_eq!(strips.iter().map(|(_, s)| *s).reduce(|a, b| a.join(&b)), Some(screen));
        assert!(strips.iter().map(|(_, s)| s.area()).sum::<f64>() < screen.area() * 0.1);
        assert_eq!(strips[1], (Side::Top, r(100.0, 1024.0, 1500.0, 26.0)));
        assert_eq!(strips[3], (Side::Right, r(1574.0, 50.0, 26.0, 1000.0)));
    }

    #[test]
    fn only_the_part_inside_counts() {
        assert_eq!(r(0.0, 0.0, 10.0, 10.0).meet(&r(5.0, 5.0, 10.0, 10.0)), Some(r(5.0, 5.0, 5.0, 5.0)));
        assert_eq!(r(0.0, 0.0, 10.0, 10.0).meet(&r(10.0, 0.0, 5.0, 5.0)), None);
        assert_eq!(r(0.0, 0.0, f64::NAN, 10.0).meet(&r(0.0, 0.0, 0.5, 5.0)), None);
    }

    #[test]
    fn a_message_scrolled_away_is_a_sliver_at_the_edge_of_its_list() {
        let list = r(100.0, 50.0, 800.0, 600.0);
        for gone in [r(100.0, 50.0, 800.0, 1.0), r(100.0, 649.0, 800.0, 1.0), r(100.0, 300.0, 1.0, 40.0), r(899.0, 300.0, 1.0, 40.0)] {
            assert!(gone.is_scrolled_out_of(&list), "{gone:?}");
        }
        for seen in [r(100.0, 50.0, 800.0, 30.0), r(100.0, 300.0, 800.0, 1.0), r(100.0, 50.0, 800.0, 0.0), list] {
            assert!(!seen.is_scrolled_out_of(&list), "{seen:?}");
        }
    }

    #[test]
    fn one_frame_holds_all_parts_of_a_block() {
        assert_eq!(union([r(0.0, 0.0, 10.0, 10.0), r(20.0, 5.0, 10.0, 10.0)]), Some(r(0.0, 0.0, 30.0, 15.0)));
        assert_eq!(union([]), None);
    }

    #[test]
    fn flips_to_the_window_system_that_counts_from_the_bottom() {
        assert_eq!(r(5.0, 100.0, 50.0, 20.0).flipped(900.0), r(5.0, 780.0, 50.0, 20.0));
        assert_eq!(r(5.0, -200.0, 50.0, 20.0).flipped(900.0), r(5.0, 1080.0, 50.0, 20.0));
    }

    #[test]
    fn a_big_silent_area_means_the_window_is_not_really_seen() {
        let window = r(0.0, 0.0, 100.0, 100.0);
        let said = Leaf { rect: r(0.0, 0.0, 100.0, 10.0), says_something: true };
        assert!(is_blind(&window, &[]));
        assert!(!is_blind(&window, &[Leaf { rect: r(0.0, 0.0, 100.0, 10.0), says_something: true }]));
        assert!(is_blind(&window, &[said, Leaf { rect: r(0.0, 10.0, 100.0, 90.0), says_something: false }]));
    }

    #[test]
    fn paragraphs_keep_their_place_in_utf16_units() {
        let found = paragraphs("Привіт 👋\n\n  Друга  \r\nend", 5);
        assert_eq!(
            found,
            vec![
                Paragraph { start: 5, len: 9, text: "Привіт 👋".into() },
                Paragraph { start: 16, len: 9, text: "Друга".into() },
                Paragraph { start: 27, len: 3, text: "end".into() },
            ]
        );
    }

    #[test]
    fn a_jump_inside_a_page_is_not_another_page() {
        assert!(same_page("https://a.test/doc", "https://a.test/doc#part-2"));
        assert!(!same_page("https://a.test/doc", "https://a.test/other"));
        assert!(!same_page("https://a.test/watch?v=1", "https://a.test/watch?v=2"));
    }

    #[test]
    fn a_count_of_new_messages_does_not_make_another_title() {
        for title in ["Inbox", "(3) Inbox", "(99+) Inbox"] {
            assert_eq!(without_count(title), "Inbox", "{title}");
        }
        for title in ["Order 12", "Report (2)", "(draft) Inbox", "Inbox (old)", "()"] {
            assert_eq!(without_count(title), title);
        }
    }

    #[test]
    fn long_text_is_cut_on_a_whole_letter() {
        assert_eq!(shortened("  їжак і кіт ", 4), "їжак…");
        assert_eq!(shortened("кіт", 4), "кіт");
    }

    #[test]
    fn a_list_of_suggestions_over_a_window_is_not_the_window_in_front() {
        let at = |x, y, w, h| Rect { x, y, w, h };
        let (list, safari, other) = (at(300.0, 60.0, 500.0, 240.0), at(100.0, 25.0, 1200.0, 800.0), at(50.0, 50.0, 900.0, 700.0));
        assert_eq!(real_window(&[list, safari, other], || vec![other, safari]), 1);
        assert_eq!(real_window(&[other, safari], || vec![safari, other]), 0);
        let (sheet, small) = (at(80.0, 60.0, 700.0, 500.0), at(100.0, 25.0, 600.0, 300.0));
        assert_eq!(real_window(&[sheet, small], || vec![sheet, small]), 0);
        assert_eq!(real_window(&[list, safari], Vec::new), 0);
        assert_eq!(real_window(&[safari], || panic!("one window needs no question")), 0);
    }

    #[test]
    fn a_bubble_over_the_main_window_gives_way_to_it() {
        let (bubble, page, other) = (r(900.0, 90.0, 380.0, 150.0), r(100.0, 25.0, 1200.0, 800.0), r(50.0, 50.0, 900.0, 700.0));
        assert_eq!(main_under(&[bubble, page, other], 0, || Some(page)), 1);
        assert_eq!(main_under(&[bubble, other, page], 0, || Some(page)), 2);
        assert_eq!(main_under(&[page, other], 0, || Some(page)), 0);
        assert_eq!(main_under(&[other, page], 0, || Some(other)), 0);
        assert_eq!(main_under(&[page, bubble], 0, || Some(bubble)), 0);
        let beside = r(1400.0, 90.0, 380.0, 150.0);
        assert_eq!(main_under(&[beside, page], 0, || Some(page)), 0);
        assert_eq!(main_under(&[bubble, page], 0, || None), 0);
        assert_eq!(main_under(&[page], 0, || panic!("one window needs no question")), 0);
    }
}
