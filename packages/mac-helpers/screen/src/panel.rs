use mac_windows::geometry::Rect;
use objc2::rc::Retained;
use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSApplication, NSBackingStoreType, NSColor, NSPanel, NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowLevel, NSWindowStyleMask};
use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::CGColor;
use objc2_quartz_core::CALayer;

use crate::wire::Paint;

pub fn cg(r: Rect) -> CGRect {
    CGRect { origin: CGPoint { x: r.x, y: r.y }, size: CGSize { width: r.w, height: r.h } }
}

pub fn overlay_panel(mtm: MainThreadMarker, level: NSWindowLevel) -> Retained<NSPanel> {
    let style = NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel;
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(NSPanel::alloc(mtm), cg(Rect { x: 0.0, y: 0.0, w: 10.0, h: 10.0 }), style, NSBackingStoreType::Buffered, false);
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setIgnoresMouseEvents(true);
    panel.setLevel(level);
    panel.setOpaque(false);
    panel.setHasShadow(false);
    panel.setHidesOnDeactivate(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary | NSWindowCollectionBehavior::Stationary | NSWindowCollectionBehavior::IgnoresCycle,
    );
    panel
}

pub fn put_layer(panel: &NSPanel, layer: &CALayer) {
    let Some(view) = panel.contentView() else { return };
    view.setWantsLayer(true);
    if let Some(root) = view.layer() {
        root.addSublayer(layer);
    }
}

pub fn color_now(app: &NSApplication, paint: Paint) -> CFRetained<CGColor> {
    let dark = app.effectiveAppearance().name().to_string().contains("Dark");
    match if dark { paint.dark } else { paint.light } {
        Some([r, g, b]) => CGColor::new_srgb(r, g, b, 1.0),
        None => NSColor::controlAccentColor().CGColor().into(),
    }
}
