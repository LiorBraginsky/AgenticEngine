use std::collections::HashMap;

use mac_windows::geometry::{is_blank, letters};

use crate::calls::Failed;
use crate::listing::{same_text, LISTED_CHARS, MAX_SHOWN};

const FORMATTED_CHARS: usize = 20;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Where<'a> {
    Cursor,
    End,
    InPlaceOf(&'a str),
    All,
}

#[derive(Debug, PartialEq)]
pub struct Part {
    pub start: usize,
    pub len: usize,
    pub text: String,
}

#[derive(Debug, PartialEq)]
pub enum Edit {
    AsItIs,
    All,
    Part(Part),
}

pub fn edit(at: Where, shown: &str, now: Option<&str>, is_lookup: bool) -> Result<Edit, Failed> {
    let refused = |code: &'static str, why: String| Err(Failed::new(code, format!("Nothing was typed. {why}")));
    if at == Where::Cursor {
        return Ok(Edit::AsItIs);
    }
    if at == Where::All && is_lookup {
        return Ok(Edit::All);
    }
    let Some(now) = now else {
        return refused("unreadable", "The field does not tell what is in it, so its text cannot be changed safely. Without replace, old_text and at_end the text goes where the cursor is.".into());
    };
    match at {
        Where::Cursor => Ok(Edit::AsItIs),
        Where::End => Ok(Edit::Part(Part { start: units(now), len: 0, text: String::new() })),
        Where::All if now.chars().count() > LISTED_CHARS => refused("would_erase", format!("replace would erase the whole text of this field, {} characters. To add, use at_end. To change a part, or all of it, give that text in old_text.{}", now.chars().count(), whole(now))),
        Where::All if is_blank(now) => Ok(Edit::AsItIs),
        Where::All if !same_text(shown, now) => refused("text_changed", format!("You have not seen the whole text of this field. To change it, give that text in old_text, or call read_window first.{}", whole(now))),
        Where::All => Ok(Edit::All),
        Where::InPlaceOf(old) => match find(now, old)[..] {
            [(from, to)] if is_blank(&now[..from]) && is_blank(&now[to..]) => Ok(Edit::All),
            [(from, to)] => Ok(Edit::Part(Part { start: units(&now[..from]), len: units(&now[from..to]), text: now[from..to].into() })),
            [] => refused("no_such_text", format!("old_text is not in the field. Give it exactly as it stands there.{}", whole(now))),
            _ => refused("many_such_texts", format!("old_text is in the field more than once. Give more of the text around it.{}", whole(now))),
        },
    }
}

fn whole(now: &str) -> String {
    if now.chars().count() > MAX_SHOWN { " The text is too long to show here in full: tell the user if that stops you.".into() } else { format!(" The field holds: {now:?}") }
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

fn words(text: &str) -> Vec<(usize, &str)> {
    text.split_whitespace().map(|word| (word.as_ptr() as usize - text.as_ptr() as usize, word)).collect()
}

fn find(text: &str, old: &str) -> Vec<(usize, usize)> {
    let old = old.trim();
    if old.is_empty() {
        return Vec::new();
    }
    let exact: Vec<(usize, usize)> = text.char_indices().filter(|(at, _)| text[*at..].starts_with(old)).map(|(at, _)| (at, at + old.len())).collect();
    if !exact.is_empty() {
        return exact;
    }
    let (held, wanted) = (words(text), words(old));
    held.windows(wanted.len()).filter(|part| part.iter().map(|(_, w)| w).eq(wanted.iter().map(|(_, w)| w))).map(|part| (part[0].0, part[part.len() - 1].0 + part[part.len() - 1].1.len())).collect()
}

pub fn same_letters(a: &str, b: &str) -> bool {
    letters(a) == letters(b)
}

fn still_holds(now: &str, before: &str, meant: &str) -> bool {
    let (now, kept) = (letters(now), letters(before).replacen(&letters(meant), "", 1));
    let mut now = now.chars();
    kept.chars().all(|c| now.any(|n| n == c))
}

pub fn was_added_instead(before: Option<&str>, now: Option<&str>, typed: &str) -> bool {
    let (Some(before), Some(now)) = (before.map(letters), now.map(letters)) else { return false };
    let typed = letters(typed);
    let is_added = now == format!("{before}{typed}") || (!typed.contains(&before) && now.contains(&before));
    !before.is_empty() && now != before && is_added
}

fn gone(before: &str, now: &str, meant: &str) -> String {
    let mut there: HashMap<&str, usize> = HashMap::new();
    for word in now.split_whitespace().chain(meant.split_whitespace()) {
        *there.entry(word).or_default() += 1;
    }
    let mut gone = Vec::new();
    for word in before.split_whitespace() {
        match there.get_mut(word) {
            Some(n) if *n > 0 => *n -= 1,
            _ => gone.push(word),
        }
    }
    gone.join(" ")
}

#[derive(Debug, PartialEq)]
pub enum Left {
    Everything,
    Without(String),
    LostMore(String),
}

pub fn left(before: Option<&str>, now: Option<&str>, meant: &str) -> Left {
    let (Some(before), Some(now)) = (before, now) else { return Left::Everything };
    let gone = if still_holds(now, before, meant) { String::new() } else { gone(before, now, meant) };
    if before.chars().count() > LISTED_CHARS && letters(&gone).chars().count() > FORMATTED_CHARS {
        Left::LostMore(gone)
    } else if !letters(meant).is_empty() && !letters(now).contains(&letters(meant)) {
        Left::Without(meant.into())
    } else {
        Left::Everything
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note() -> String {
        (1..=40).map(|n| format!("{n}. Пункт про те, що треба зробити 🙂\n")).collect()
    }

    fn code(edit: Result<Edit, Failed>) -> &'static str {
        edit.expect_err("refused").code
    }

    #[test]
    fn a_long_text_is_never_replaced_as_a_whole_and_the_refusal_shows_it() {
        let note = note();
        for shown in [note.as_str(), "1. Пункт", ""] {
            let refused = edit(Where::All, shown, Some(&note), false).expect_err("refused");
            assert_eq!(refused.code, "would_erase");
            assert!(refused.why.contains("40. Пункт") && refused.why.contains("at_end"));
        }
        let huge = "word ".repeat(2_000);
        let refused = edit(Where::All, &huge, Some(&huge), false).expect_err("refused");
        assert!(refused.code == "would_erase" && refused.why.len() < 600);
    }

    #[test]
    fn a_short_text_is_replaced_only_as_it_was_shown() {
        assert_eq!(edit(Where::All, "old  draft", Some("old\ndraft"), false), Ok(Edit::All));
        assert_eq!(edit(Where::All, "", Some("\u{200b}\n"), false), Ok(Edit::AsItIs), "an editor that draws its own text may look empty: nothing is selected in it");
        assert_eq!(code(edit(Where::All, "old draft", Some("old draft and more"), false)), "text_changed");
        assert_eq!(code(edit(Where::All, "", None, false)), "unreadable");
    }

    #[test]
    fn a_long_address_or_search_may_be_replaced() {
        assert_eq!(edit(Where::All, "", Some(&"a".repeat(900)), true), Ok(Edit::All));
        assert_eq!(edit(Where::All, "", None, true), Ok(Edit::All));
    }

    #[test]
    fn a_part_is_found_by_its_words_and_counted_as_macos_counts() {
        let note = note();
        let Ok(Edit::Part(part)) = edit(Where::InPlaceOf("2. Пункт про те, що  треба зробити 🙂 3. Пункт"), "", Some(&note), false).map_err(|e| e.why) else { panic!("a part") };
        let utf16: Vec<u16> = note.encode_utf16().collect();
        assert_eq!(String::from_utf16(&utf16[part.start..part.start + part.len]).expect("text"), part.text);
        assert!(part.text.starts_with("2. ") && part.text.ends_with("3. Пункт"));
        assert_eq!(edit(Where::InPlaceOf(&note), "", Some(&note), false), Ok(Edit::All), "who gives the whole text has seen it");
        assert_eq!(code(edit(Where::InPlaceOf("41. Пункт"), "", Some(&note), false)), "no_such_text");
        assert_eq!(code(edit(Where::InPlaceOf("треба зробити"), "", Some(&note), false)), "many_such_texts");
        assert_eq!(code(edit(Where::InPlaceOf("aa"), "", Some("aaa"), false)), "many_such_texts");
        assert_eq!(code(edit(Where::InPlaceOf("12. Пункт"), "", None, false)), "unreadable");
    }

    #[test]
    fn text_that_was_added_where_it_had_to_replace_is_noticed() {
        assert!(was_added_instead(Some("old"), Some("old new"), "new"));
        assert!(was_added_instead(Some("See you"), Some("See youSee you at 5"), "See you at 5"));
        assert!(!was_added_instead(Some("old"), Some("old"), "new"), "nothing arrived");
        assert!(!was_added_instead(Some("old"), Some("new"), "new"));
        assert!(!was_added_instead(Some("old"), Some("old and new"), "old and new"));
        assert!(!was_added_instead(Some("\u{200b}"), Some("new"), "new"));
        assert!(same_letters("\u{feff}hi\n", "hi") && !same_letters("hi", "hi all"));
    }

    #[test]
    fn the_end_is_after_the_last_unit() {
        assert_eq!(edit(Where::End, "", Some("a🙂"), false), Ok(Edit::Part(Part { start: 3, len: 0, text: String::new() })));
        assert_eq!(code(edit(Where::End, "", None, false)), "unreadable");
    }

    #[test]
    fn what_is_gone_from_the_field_is_told() {
        let note = note();
        assert_eq!(left(Some(&note), Some(&format!("{note}41. New")), ""), Left::Everything);
        assert_eq!(left(Some("one two three"), Some("one 2 three"), "two"), Left::Without("two".into()));
        assert!(matches!(left(Some(&note), Some("41. New"), ""), Left::LostMore(gone) if gone.contains("40. Пункт")));
        assert!(matches!(left(Some(&note), Some("41. New"), "3. Пункт"), Left::LostMore(_)));
        assert_eq!(left(Some("old"), Some("old new"), "old"), Left::Everything);
        assert_eq!(left(Some("old"), Some(""), "old"), Left::Without("old".into()));
        let formatted = note.replace("1. Пункт", "\u{2022} Пункт");
        assert_eq!(left(Some(&note), Some(&format!("{formatted}New")), ""), Left::Everything, "a list that the app formats is not lost text");
        let link = format!("{note}https://example.com/a/long/address/of/a/page");
        assert_eq!(left(Some(&link), Some(&format!("{link}, and more")), ""), Left::Everything, "glued to the last word");
        assert_eq!(left(Some("Write a message"), Some("Hi"), ""), Left::Everything, "a hint of an empty field is not lost text");
        assert_eq!(left(None, Some("x"), ""), Left::Everything);
    }
}
