use objc2::rc::Retained;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSPanel, NSScreen, NSStatusWindowLevel};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::CGColor;
use objc2_quartz_core::{CALayer, CATransaction};

use crate::panel::{overlay_panel, put_layer};
use crate::wire::Level;

const LINE: f64 = 2.0;
const SPREAD: f64 = 14.0;
const CORNER: f64 = 10.0;
const QUIET: f32 = 0.45;
const FADE_S: f64 = 0.6;

pub struct Glow {
    mtm: MainThreadMarker,
    drawn: Option<(Retained<NSPanel>, Retained<CALayer>)>,
    level: Level,
}

impl Glow {
    pub fn new(mtm: MainThreadMarker) -> Self {
        Glow { mtm, drawn: None, level: Level::Off }
    }

    pub fn set(&mut self, level: Level, color: &CGColor) {
        self.level = level;
        self.show(level, color, FADE_S);
    }

    pub fn flash(&mut self, color: &CGColor) {
        self.show(Level::Bright, color, 0.0);
        CATransaction::flush();
    }

    pub fn settle(&mut self, color: &CGColor) {
        self.show(self.level, color, FADE_S);
    }

    fn show(&mut self, level: Level, color: &CGColor, fade_s: f64) {
        if level == Level::Off && self.drawn.is_none() {
            return;
        }
        let Some(screen) = NSScreen::mainScreen(self.mtm).map(|s| s.frame()) else { return };
        let mtm = self.mtm;
        let (panel, line) = self.drawn.get_or_insert_with(|| draw(mtm));
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        panel.setFrame_display(screen, true);
        line.setFrame(CGRect { origin: CGPoint { x: 0.0, y: 0.0 }, size: screen.size });
        line.setBorderColor(Some(color));
        line.setShadowColor(Some(color));
        CATransaction::commit();
        if level != Level::Off {
            panel.orderFrontRegardless();
        }
        CATransaction::begin();
        CATransaction::setAnimationDuration(fade_s);
        line.setOpacity(match level {
            Level::Off => 0.0,
            Level::On => QUIET,
            Level::Bright => 1.0,
        });
        CATransaction::commit();
    }
}

fn draw(mtm: MainThreadMarker) -> (Retained<NSPanel>, Retained<CALayer>) {
    let panel = overlay_panel(mtm, NSStatusWindowLevel);
    let line = CALayer::layer();
    line.setOpacity(0.0);
    line.setBorderWidth(LINE);
    line.setCornerRadius(CORNER);
    line.setShadowOpacity(1.0);
    line.setShadowRadius(SPREAD);
    line.setShadowOffset(CGSize { width: 0.0, height: 0.0 });
    put_layer(&panel, &line);
    (panel, line)
}
