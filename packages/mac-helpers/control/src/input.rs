use std::thread::sleep;
use std::time::Duration;

use mac_windows::geometry::Rect;
use objc2_core_foundation::CGPoint;
use objc2_core_graphics::{CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, CGScrollEventUnit};

const KEY_A: u16 = 0;
const KEY_RETURN: u16 = 36;
const KEY_TAB: u16 = 48;
const KEY_DOWN: u16 = 125;
const UNITS_AT_ONCE: usize = 20;
const BETWEEN: Duration = Duration::from_millis(8);
const SETTLE: Duration = Duration::from_millis(60);

fn center(rect: &Rect) -> CGPoint {
    CGPoint { x: rect.x + rect.w / 2.0, y: rect.y + rect.h / 2.0 }
}

fn mouse(kind: CGEventType, at: CGPoint) {
    let event = CGEvent::new_mouse_event(None, kind, at, CGMouseButton::Left);
    CGEvent::post(CGEventTapLocation::HIDEventTap, event.as_deref());
}

pub fn click(rect: &Rect) {
    let at = center(rect);
    mouse(CGEventType::MouseMoved, at);
    sleep(SETTLE);
    mouse(CGEventType::LeftMouseDown, at);
    sleep(BETWEEN);
    mouse(CGEventType::LeftMouseUp, at);
    sleep(SETTLE);
}

pub fn wheel(rect: &Rect, pixels: i32, times: u32) {
    mouse(CGEventType::MouseMoved, center(rect));
    sleep(SETTLE);
    for _ in 0..times {
        let event = CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 1, pixels, 0, 0);
        CGEvent::post(CGEventTapLocation::HIDEventTap, event.as_deref());
        sleep(SETTLE);
    }
}

fn key(pid: i32, code: u16, flags: CGEventFlags) {
    for down in [true, false] {
        let event = CGEvent::new_keyboard_event(None, code, down);
        CGEvent::set_flags(event.as_deref(), flags);
        CGEvent::post_to_pid(pid, event.as_deref());
        sleep(BETWEEN);
    }
}

pub fn enter(pid: i32) {
    key(pid, KEY_RETURN, CGEventFlags::empty());
    sleep(SETTLE);
}

pub fn tab(pid: i32) {
    key(pid, KEY_TAB, CGEventFlags::empty());
    sleep(SETTLE);
}

pub fn select_all(pid: i32) {
    key(pid, KEY_A, CGEventFlags::MaskCommand);
    sleep(SETTLE);
}

pub fn to_the_end(pid: i32) {
    key(pid, KEY_DOWN, CGEventFlags::MaskCommand);
    sleep(SETTLE);
}

pub fn type_text(pid: i32, text: &str) {
    for (n, line) in text.replace("\r\n", "\n").split(['\n', '\r']).enumerate() {
        if n > 0 {
            key(pid, KEY_RETURN, CGEventFlags::MaskShift);
        }
        for chunk in chunks(line) {
            for down in [true, false] {
                let event = CGEvent::new_keyboard_event(None, 0, down);
                CGEvent::set_flags(event.as_deref(), CGEventFlags::empty());
                unsafe { CGEvent::keyboard_set_unicode_string(event.as_deref(), chunk.len() as _, chunk.as_ptr()) };
                CGEvent::post_to_pid(pid, event.as_deref());
            }
            sleep(BETWEEN);
        }
    }
    sleep(SETTLE);
}

fn chunks(line: &str) -> Vec<Vec<u16>> {
    let mut out: Vec<Vec<u16>> = Vec::new();
    for c in line.chars().map(|c| if c.is_control() { ' ' } else { c }) {
        if out.last().map_or(true, |last| last.len() + c.len_utf16() > UNITS_AT_ONCE) {
            out.push(Vec::new());
        }
        let mut units = [0; 2];
        out.last_mut().expect("a chunk").extend_from_slice(c.encode_utf16(&mut units));
    }
    out
}
