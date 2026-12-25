const SECRETS: [&str; 8] = [
    "com.apple.Passwords",
    "com.apple.keychainaccess",
    "com.apple.SecurityAgent",
    "com.apple.systempreferences",
    "com.1password.1password",
    "com.agilebits.onepassword7",
    "com.bitwarden.desktop",
    "org.keepassxc.keepassxc",
];

const TERMINALS: [&str; 9] = [
    "com.apple.Terminal",
    "com.googlecode.iterm2",
    "dev.warp.Warp-Stable",
    "com.mitchellh.ghostty",
    "net.kovidgoyal.kitty",
    "org.alacritty",
    "com.github.wez.wezterm",
    "co.zeit.hyper",
    "com.apple.ScriptEditor2",
];

pub fn why_closed(bundle: &str) -> Option<&'static str> {
    let is = |list: &[&str]| list.iter().any(|b| b.eq_ignore_ascii_case(bundle));
    if is(&SECRETS) {
        return Some("Engine does not work in this app: it holds passwords or the Mac's own settings. The user has to do this step.");
    }
    is(&TERMINALS).then_some("Engine does not work in this app: it can run commands. The user has to do this step.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords_settings_and_terminals_stay_closed() {
        for bundle in ["com.apple.systempreferences", "com.apple.passwords", "com.apple.Terminal"] {
            assert!(why_closed(bundle).is_some(), "{bundle}");
        }
        assert_eq!(why_closed("com.apple.Notes"), None);
    }
}
