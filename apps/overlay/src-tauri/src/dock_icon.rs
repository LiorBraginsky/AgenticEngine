use tauri::Theme;

#[cfg(any(target_os = "macos", test))]
fn picture(theme: Theme) -> &'static [u8] {
    match theme {
        Theme::Light => include_bytes!("../icons/icon-light.png"),
        _ => include_bytes!("../icons/icon.png"),
    }
}

#[cfg(target_os = "macos")]
pub fn show(theme: Theme) {
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSData};
    let Some(main_thread) = MainThreadMarker::new() else {
        eprintln!("[dock-icon] not on the main thread, the icon stays");
        return;
    };
    let data = NSData::with_bytes(picture(theme));
    let Some(image) = NSImage::initWithData(main_thread.alloc(), &data) else {
        eprintln!("[dock-icon] the picture did not open, the icon stays");
        return;
    };
    unsafe { NSApplication::sharedApplication(main_thread).setApplicationIconImage(Some(&image)) };
}

#[cfg(not(target_os = "macos"))]
pub fn show(_theme: Theme) {}

#[cfg(test)]
mod tests {
    use super::picture;
    use tauri::{image::Image, Theme};

    fn tile_brightness(image: &Image) -> u8 {
        let (x, y) = (image.width() / 2, image.height() / 7);
        let at = ((y * image.width() + x) * 4) as usize;
        let pixel = &image.rgba()[at..at + 4];
        assert_eq!(pixel[3], 255);
        pixel[0]
    }

    #[test]
    fn the_dock_tile_is_dark_in_the_light_theme_and_bone_in_the_dark_one() {
        assert_eq!(picture(Theme::Light), include_bytes!("../icons/icon-light.png"));
        assert!(tile_brightness(&tauri::include_image!("icons/icon-light.png")) < 64);
        assert_eq!(picture(Theme::Dark), include_bytes!("../icons/icon.png"));
        assert!(tile_brightness(&tauri::include_image!("icons/icon.png")) > 192);
    }
}
