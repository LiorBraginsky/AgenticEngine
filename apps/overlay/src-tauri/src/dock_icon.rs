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

    fn straight_top_edge(image: &Image) -> f64 {
        let width = image.width() as usize;
        let margin = (image.height() as f64 * 100.0 / 1024.0).ceil() as usize;
        let row = &image.rgba()[margin * width * 4..(margin + 1) * width * 4];
        row.chunks(4).filter(|pixel| pixel[3] > 250).count() as f64 / width as f64
    }

    #[test]
    fn the_tile_has_the_system_outline_so_macos_does_not_put_it_on_a_grey_plate() {
        for image in [
            tauri::include_image!("icons/icon.png"),
            tauri::include_image!("icons/icon-light.png"),
            tauri::include_image!("icons/128x128@2x.png"),
        ] {
            let edge = straight_top_edge(&image);
            assert!((0.33..0.40).contains(&edge), "{edge}");
        }
    }

    fn kinds(icns: &[u8]) -> Vec<&str> {
        let mut kinds = Vec::new();
        let mut at = 8;
        while at < icns.len() {
            kinds.push(std::str::from_utf8(&icns[at..at + 4]).unwrap());
            at += u32::from_be_bytes(icns[at + 4..at + 8].try_into().unwrap()) as usize;
        }
        kinds
    }

    #[test]
    fn the_bundle_icon_starts_at_64_pixels_because_macos_puts_smaller_ones_on_a_grey_plate() {
        let icns = include_bytes!("../icons/icon.icns");
        assert_eq!(kinds(icns), ["ic12", "ic07", "ic13", "ic08", "ic14", "ic09", "ic10"]);
    }
}
