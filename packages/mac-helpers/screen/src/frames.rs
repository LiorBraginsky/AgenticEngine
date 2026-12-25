use mac_windows::geometry::Rect;
use objc2::rc::Retained;
use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSBackingStoreType, NSColor, NSFloatingWindowLevel, NSPanel, NSScreen, NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowStyleMask};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::CGColor;
use objc2_quartz_core::{CALayer, CATransaction};

const GAP: f64 = 6.0;
const GLOW: f64 = 18.0;
const LINE: f64 = 3.0;
const CORNER: f64 = 10.0;
const BLUE: (f64, f64, f64) = (0.04, 0.52, 1.0);

struct Frame {
    panel: Retained<NSPanel>,
    line: Retained<CALayer>,
    at: Option<Rect>,
}

pub struct Frames {
    mtm: MainThreadMarker,
    frames: Vec<Frame>,
}

fn cg(r: Rect) -> CGRect {
    CGRect { origin: CGPoint { x: r.x, y: r.y }, size: CGSize { width: r.w, height: r.h } }
}

impl Frame {
    fn new(mtm: MainThreadMarker) -> Self {
        let style = NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel;
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(NSPanel::alloc(mtm), cg(Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 }), style, NSBackingStoreType::Buffered, false);
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setIgnoresMouseEvents(true);
        panel.setLevel(NSFloatingWindowLevel);
        panel.setOpaque(false);
        panel.setHasShadow(false);
        panel.setHidesOnDeactivate(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary | NSWindowCollectionBehavior::Stationary | NSWindowCollectionBehavior::IgnoresCycle,
        );
        let line = CALayer::layer();
        let blue = CGColor::new_srgb(BLUE.0, BLUE.1, BLUE.2, 1.0);
        line.setBorderWidth(LINE);
        line.setBorderColor(Some(&blue));
        line.setCornerRadius(CORNER);
        line.setShadowColor(Some(&blue));
        line.setShadowOpacity(0.9);
        line.setShadowRadius(GLOW / 2.0);
        line.setShadowOffset(CGSize { width: 0.0, height: 0.0 });
        if let Some(view) = panel.contentView() {
            view.setWantsLayer(true);
            if let Some(root) = view.layer() {
                root.addSublayer(&line);
            }
        }
        Frame { panel, line, at: None }
    }

    fn show(&mut self, rect: Rect, primary_height: f64) {
        if self.at == Some(rect) {
            return;
        }
        let new = self.at.is_none();
        self.at = Some(rect);
        let outer = rect.grow(GAP + GLOW);
        CATransaction::begin();
        CATransaction::setDisableActions(true);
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

    pub fn show(&mut self, rects: &[Rect]) {
        let Some(primary) = NSScreen::screens(self.mtm).firstObject().map(|s| s.frame().size.height) else { return };
        while self.frames.len() < rects.len() {
            self.frames.push(Frame::new(self.mtm));
        }
        for (i, frame) in self.frames.iter_mut().enumerate() {
            match rects.get(i) {
                Some(rect) => frame.show(*rect, primary),
                None => frame.hide(),
            }
        }
    }

    pub fn hide(&mut self) {
        self.frames.iter_mut().for_each(Frame::hide);
    }
}
