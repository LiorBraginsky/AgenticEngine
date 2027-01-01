use tauri::image::Image;

pub const CONNECTING: &str = "connecting";

pub fn look(status: &str) -> (Image<'static>, &'static str) {
    match status {
        "connected" => (tauri::include_image!("icons/tray.png"), "Engine — connected"),
        CONNECTING => (tauri::include_image!("icons/tray-off.png"), "Engine — connecting…"),
        _ => (tauri::include_image!("icons/tray-off.png"), "Engine — daemon unreachable"),
    }
}

#[cfg(test)]
mod tests {
    use super::{look, CONNECTING};

    fn strongest_alpha(status: &str) -> u8 {
        look(status).0.rgba().chunks(4).map(|pixel| pixel[3]).max().unwrap()
    }

    #[test]
    fn the_tray_icon_is_a_square_black_template_with_a_clear_background() {
        for status in ["connected", CONNECTING, "disconnected"] {
            let (icon, _) = look(status);
            assert_eq!((icon.width(), icon.height()), (44, 44), "{status}");
            assert!(icon.rgba().chunks(4).all(|pixel| pixel[..3] == [0, 0, 0]), "{status}");
            assert!(icon.rgba().chunks(4).any(|pixel| pixel[3] == 0), "{status}");
        }
    }

    #[test]
    fn the_tray_icon_is_full_only_when_the_daemon_answers() {
        assert_eq!(strongest_alpha("connected"), 255);
        for status in [CONNECTING, "disconnected"] {
            assert!((64..128).contains(&strongest_alpha(status)), "{status}");
        }
    }

    #[test]
    fn the_tooltip_tells_the_three_states_apart() {
        assert_eq!(look("connected").1, "Engine — connected");
        assert_eq!(look(CONNECTING).1, "Engine — connecting…");
        assert_eq!(look("disconnected").1, "Engine — daemon unreachable");
    }
}
