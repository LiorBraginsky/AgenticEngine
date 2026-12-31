use mac_windows::geometry::Rect;
use objc2::rc::Retained;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSFloatingWindowLevel, NSPanel, NSScreen};
use objc2_core_foundation::CGSize;
use objc2_core_graphics::CGColor;
use objc2_quartz_core::{CALayer, CATransaction};

use crate::panel::{cg, overlay_panel, put_layer};

const GAP: f64 = 6.0;
const GLOW: f64 = 18.0;
const LINE: f64 = 3.0;
const CORNER: f64 = 10.0;

struct Frame {
    panel: Retained<NSPanel>,
    line: Retained<CALayer>,
    at: Option<Rect>,
}

pub struct Frames {
    mtm: MainThreadMarker,
    frames: Vec<Frame>,
}

impl Frame {
    fn new(mtm: MainThreadMarker) -> Self {
        let panel = overlay_panel(mtm, NSFloatingWindowLevel);
        let line = CALayer::layer();
        line.setBorderWidth(LINE);
        line.setCornerRadius(CORNER);
        line.setShadowOpacity(0.9);
        line.setShadowRadius(GLOW / 2.0);
        line.setShadowOffset(CGSize { width: 0.0, height: 0.0 });
        put_layer(&panel, &line);
        Frame { panel, line, at: None }
    }

    fn show(&mut self, rect: Rect, primary_height: f64, color: &CGColor) {
        if self.at == Some(rect) {
            return;
        }
        let new = self.at.is_none();
        self.at = Some(rect);
        let outer = rect.grow(GAP + GLOW);
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        self.line.setBorderColor(Some(color));
        self.line.setShadowColor(Some(color));
        self.panel.setFrame_display(cg(outer.flipped(primary_height)), true);
        self.line.setFrame(cg(Rect { x: GLOW, y: GLOW, w: outer.w - 2.0 * GLOW, h: outer.h - 2.0 * GLOW }));
        CATransaction::commit();
        if new {
            self.panel.orderFrontRegardless();
        }
    }

    fn hide(&mut self) {
        if self.at.take().is_some() {
            self.panel.orderOut(None);
        }
    }
}

impl Frames {
    pub fn new(mtm: MainThreadMarker) -> Self {
        Frames { mtm, frames: Vec::new() }
    }

    pub fn show(&mut self, rects: &[Rect], color: &CGColor) {
        let Some(primary) = NSScreen::screens(self.mtm).firstObject().map(|s| s.frame().size.height) else { return };
        while self.frames.len() < rects.len() {
            self.frames.push(Frame::new(self.mtm));
        }
        for (i, frame) in self.frames.iter_mut().enumerate() {
            match rects.get(i) {
                Some(rect) => frame.show(*rect, primary, color),
                None => frame.hide(),
            }
        }
    }

    pub fn hide(&mut self) {
        self.frames.iter_mut().for_each(Frame::hide);
    }
}
