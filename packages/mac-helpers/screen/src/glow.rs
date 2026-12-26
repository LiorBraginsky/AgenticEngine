use mac_windows::geometry::{edges, Rect, Side};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSPanel, NSScreen, NSStatusWindowLevel};
use objc2_core_foundation::{CFRetained, CGPoint};
use objc2_core_graphics::CGColor;
use objc2_foundation::NSArray;
use objc2_quartz_core::{CAGradientLayer, CALayer, CATransaction};

use crate::panel::{cg, overlay_panel, put_layer};
use crate::wire::Level;

const LINE: f64 = 2.0;
const WIDE: f64 = 26.0;
const NEAR: f64 = 0.55;
const FAR: f64 = 0.16;
const QUIET: f32 = 0.45;
const FADE_S: f64 = 0.6;

struct Strip {
    side: Side,
    panel: Retained<NSPanel>,
    whole: Retained<CALayer>,
    spread: Retained<CAGradientLayer>,
    line: Retained<CALayer>,
}

pub struct Glow {
    mtm: MainThreadMarker,
    strips: Vec<Strip>,
    screen: Option<Rect>,
    color: Option<CFRetained<CGColor>>,
    level: Level,
    shown: Level,
}

impl Glow {
    pub fn new(mtm: MainThreadMarker) -> Self {
        Glow { mtm, strips: Vec::new(), screen: None, color: None, level: Level::Off, shown: Level::Off }
    }

    pub fn set(&mut self, level: Level, color: &CFRetained<CGColor>) {
        self.level = level;
        self.show(level, color, FADE_S);
    }

    pub fn flash(&mut self, color: &CFRetained<CGColor>) {
        self.show(Level::Bright, color, 0.0);
        CATransaction::flush();
    }

    pub fn settle(&mut self, color: &CFRetained<CGColor>) {
        self.show(self.level, color, FADE_S);
    }

    fn show(&mut self, level: Level, color: &CFRetained<CGColor>, fade_s: f64) {
        if level == Level::Off && self.shown == Level::Off {
            return;
        }
        let Some(screen) = NSScreen::mainScreen(self.mtm).map(|s| s.frame()) else { return };
        let screen = Rect { x: screen.origin.x, y: screen.origin.y, w: screen.size.width, h: screen.size.height };
        let same_place = self.screen == Some(screen);
        let same_color = self.color.as_ref().is_some_and(|c| CGColor::equal_to_color(Some(c), Some(color)));
        if same_place && same_color && self.shown == level {
            return;
        }
        if self.strips.is_empty() {
            self.strips = edges(&screen, WIDE).map(|(side, _)| Strip::new(self.mtm, side)).into();
        }
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        for (strip, (_, rect)) in self.strips.iter().zip(edges(&screen, WIDE)) {
            if !same_place {
                strip.lay(rect);
            }
            if !same_color {
                strip.paint(color);
            }
            if self.shown == Level::Off {
                strip.panel.orderFrontRegardless();
            }
        }
        CATransaction::commit();
        CATransaction::begin();
        CATransaction::setAnimationDuration(fade_s);
        for strip in &self.strips {
            strip.whole.setOpacity(match level {
                Level::Off => 0.0,
                Level::On => QUIET,
                Level::Bright => 1.0,
            });
        }
        CATransaction::commit();
        (self.screen, self.color, self.shown) = (Some(screen), Some(color.clone()), level);
    }
}

impl Strip {
    fn new(mtm: MainThreadMarker, side: Side) -> Self {
        let panel = overlay_panel(mtm, NSStatusWindowLevel);
        let (whole, spread, line) = (CALayer::layer(), CAGradientLayer::layer(), CALayer::layer());
        whole.setOpacity(0.0);
        let (edge, inside) = match side {
            Side::Bottom => ((0.5, 0.0), (0.5, 1.0)),
            Side::Top => ((0.5, 1.0), (0.5, 0.0)),
            Side::Left => ((0.0, 0.5), (1.0, 0.5)),
            Side::Right => ((1.0, 0.5), (0.0, 0.5)),
        };
        spread.setStartPoint(CGPoint { x: edge.0, y: edge.1 });
        spread.setEndPoint(CGPoint { x: inside.0, y: inside.1 });
        whole.addSublayer(&spread);
        whole.addSublayer(&line);
        put_layer(&panel, &whole);
        Strip { side, panel, whole, spread, line }
    }

    fn lay(&self, rect: Rect) {
        self.panel.setFrame_display(cg(rect), true);
        let all = Rect { x: 0.0, y: 0.0, ..rect };
        self.whole.setFrame(cg(all));
        self.spread.setFrame(cg(all));
        self.line.setFrame(cg(match self.side {
            Side::Bottom => Rect { h: LINE, ..all },
            Side::Top => Rect { y: all.h - LINE, h: LINE, ..all },
            Side::Left => Rect { w: LINE, ..all },
            Side::Right => Rect { x: all.w - LINE, w: LINE, ..all },
        }));
    }

    fn paint(&self, color: &CGColor) {
        self.line.setBackgroundColor(Some(color));
        let colors: Vec<Retained<AnyObject>> = [NEAR, FAR, 0.0].iter().filter_map(|a| CGColor::new_copy_with_alpha(Some(color), *a)).map(|c| unsafe { Retained::cast_unchecked(Retained::from(c)) }).collect();
        unsafe { self.spread.setColors(Some(&NSArray::from_retained_slice(&colors))) };
    }
}
