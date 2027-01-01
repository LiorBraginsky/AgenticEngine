use std::io::{stdin, stdout, BufRead, Write};
use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::thread;
use std::time::{Duration, Instant};

use mac_windows::closed::{to_eyes, to_hands};
use mac_windows::reading::{look, look_at_engine, Place, Sight};
use objc2::rc::{autoreleasepool, Retained};
use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy, NSEventMask};
use objc2_foundation::{NSDate, NSDefaultRunLoopMode};

use crate::frames::Frames;
use crate::glow::Glow;
use crate::panel::color_now;
use crate::wire::{Answer, Ask, Paint, Problem};

const FOLLOW_EVERY_S: f64 = 0.06;
const CHECK_PAGE_EVERY: Duration = Duration::from_millis(250);
const SURE_AFTER: u32 = 2;

struct Helper {
    app: Retained<NSApplication>,
    engine: Vec<i32>,
    ignored: Vec<i32>,
    frames: Frames,
    work: Frames,
    glow: Glow,
    paint: Paint,
    sight: Option<(u64, Sight)>,
    ahead: Option<(u64, Sight)>,
    framed: Vec<Vec<usize>>,
    checked: Instant,
    doubts: u32,
}

impl Helper {
    fn answer(&mut self, ask: Ask) -> Answer {
        match ask {
            Ask::Look { id, ahead, engine } => {
                if !ahead {
                    self.clear();
                    self.sight = None;
                }
                self.ahead = None;
                let color = color_now(&self.app, self.paint);
                self.glow.flash(&color);
                let looked = if engine { look_at_engine(&self.engine) } else { look(&self.ignored, if ahead { to_hands } else { to_eyes }) };
                self.glow.settle(&color);
                match looked {
                    Ok(seen) => {
                        *(if ahead { &mut self.ahead } else { &mut self.sight }) = Some((id, seen.sight));
                        Answer::Seen { id, ok: true, window: seen.window, nodes: seen.nodes, partial: seen.partial, blind: seen.blind }
                    }
                    Err(why) => Answer::failed(id, why.into()),
                }
            }
            Ask::Frame { id, look, blocks } => {
                if self.ahead.as_ref().is_some_and(|(ahead, _)| *ahead == look) {
                    self.clear();
                    self.sight = self.ahead.take();
                }
                if !self.sight.as_ref().is_some_and(|(id, sight)| *id == look && sight.knows(&blocks)) {
                    return Answer::failed(id, Problem::Stale);
                }
                self.framed = blocks;
                Answer::done(id, self.follow())
            }
            Ask::Clear { id } => {
                self.clear();
                Answer::done(id, 0)
            }
            Ask::WorkFrame { id, rect } => {
                self.work.show(rect.as_slice(), &color_now(&self.app, self.paint));
                Answer::done(id, rect.iter().count())
            }
            Ask::Glow { id, glow } => {
                self.glow.set(glow, &color_now(&self.app, self.paint));
                Answer::done(id, 0)
            }
            Ask::Paint { id, paint } => {
                self.paint = paint;
                self.glow.settle(&color_now(&self.app, paint));
                Answer::done(id, 0)
            }
        }
    }

    fn clear(&mut self) {
        self.framed.clear();
        self.frames.hide();
    }

    fn left(&mut self) -> Option<u64> {
        let (id, sight) = self.sight.as_ref().filter(|_| !self.framed.is_empty() && self.checked.elapsed() >= CHECK_PAGE_EVERY)?;
        self.checked = Instant::now();
        self.doubts = if sight.was_left(&self.framed) { self.doubts + 1 } else { 0 };
        let id = (self.doubts >= SURE_AFTER).then_some(*id)?;
        self.doubts = 0;
        self.clear();
        self.sight = None;
        Some(id)
    }

    fn follow(&mut self) -> usize {
        let Some((_, sight)) = self.sight.as_ref().filter(|_| !self.framed.is_empty()) else { return 0 };
        match sight.place(&self.framed, &self.ignored) {
            Place::At(rects) => {
                self.frames.show(&rects, &color_now(&self.app, self.paint));
                rects.len()
            }
            Place::Covered => {
                self.frames.hide();
                0
            }
            Place::Gone => {
                self.clear();
                0
            }
        }
    }
}

pub fn run() {
    let mtm = MainThreadMarker::new().expect("main runs on the main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    app.finishLaunching();

    let lines = read_lines();
    let engine: Vec<i32> = std::env::args().skip(1).filter_map(|a| a.parse().ok()).collect();
    let ignored = engine.iter().copied().chain([std::process::id() as i32]).collect();
    let mut helper = Helper {
        app: app.clone(),
        engine,
        ignored,
        frames: Frames::new(mtm),
        work: Frames::new(mtm),
        glow: Glow::new(mtm),
        paint: Paint::default(),
        sight: None,
        ahead: None,
        framed: Vec::new(), checked: Instant::now(), doubts: 0 };
    loop {
        let line = if helper.framed.is_empty() { lines.recv().map_err(|_| TryRecvError::Disconnected) } else { lines.try_recv() };
        let go_on = autoreleasepool(|_| {
            match line {
                Ok(line) => write(&serde_json::from_str(&line).map_or_else(|_| Answer::failed(0, Problem::BadRequest), |ask| helper.answer(ask))),
                Err(TryRecvError::Disconnected) => return false,
                Err(TryRecvError::Empty) => match helper.left() {
                    Some(left) => write(&Answer::Left { left }),
                    None => {
                        helper.follow();
                    }
                },
            }
            draw(&app);
            true
        });
        if !go_on {
            return;
        }
    }
}

fn draw(app: &NSApplication) {
    let until = NSDate::dateWithTimeIntervalSinceNow(FOLLOW_EVERY_S);
    while let Some(event) = app.nextEventMatchingMask_untilDate_inMode_dequeue(NSEventMask::Any, Some(&until), unsafe { NSDefaultRunLoopMode }, true) {
        app.sendEvent(&event);
    }
}

fn read_lines() -> Receiver<String> {
    let (send, lines) = channel();
    thread::spawn(move || {
        for line in stdin().lock().lines() {
            match line {
                Ok(line) if line.trim().is_empty() => {}
                Ok(line) => {
                    if send.send(line).is_err() {
                        return;
                    }
                }
                Err(_) => return,
            }
        }
    });
    lines
}

fn write(answer: &Answer) {
    let mut out = stdout().lock();
    if let Ok(line) = serde_json::to_string(answer) {
        let _ = writeln!(out, "{line}").and_then(|()| out.flush());
    }
}
