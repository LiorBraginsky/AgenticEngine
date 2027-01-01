#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Closed {
    Passwords,
    Settings,
    Commands,
    Engine,
    Unknown,
}

const PASSWORDS: [&str; 13] = [
    "com.apple.Passwords",
    "com.apple.keychainaccess",
    "com.apple.SecurityAgent",
    "com.1password.",
    "com.agilebits.",
    "com.bitwarden.",
    "org.keepassxc.",
    "com.dashlane.",
    "com.lastpass.",
    "me.proton.pass",
    "in.sinew.enpass",
    "com.markmcguill.strongbox",
    "com.apple.LocalAuthentication",
];

const ENGINE: [&str; 1] = ["com.agentic.overlay"];

const SETTINGS: [&str; 1] = ["com.apple.systempreferences"];

const COMMANDS: [&str; 20] = [
    "com.apple.Terminal",
    "com.apple.ScriptEditor",
    "com.apple.Automator",
    "com.apple.shortcuts",
    "com.apple.dt.Xcode",
    "com.googlecode.iterm2",
    "dev.warp.",
    "com.mitchellh.ghostty",
    "net.kovidgoyal.kitty",
    "org.alacritty",
    "com.github.wez.wezterm",
    "co.zeit.hyper",
    "org.tabby",
    "com.microsoft.VSCode",
    "com.vscodium",
    "com.todesktop.230313mzl4w4u92",
    "com.exafunction.windsurf",
    "com.jetbrains.",
    "dev.zed.",
    "com.sublimetext.",
];

fn is(list: &[&str], bundle: &str) -> bool {
    let bundle = bundle.to_ascii_lowercase();
    list.iter().any(|start| bundle.starts_with(&start.to_ascii_lowercase()))
}

pub fn to_eyes(bundle: &str) -> Option<Closed> {
    is(&PASSWORDS, bundle).then_some(Closed::Passwords)
}

pub fn to_hands(bundle: &str) -> Option<Closed> {
    if bundle.is_empty() {
        return Some(Closed::Unknown);
    }
    to_eyes(bundle)
        .or_else(|| is(&ENGINE, bundle).then_some(Closed::Engine))
        .or_else(|| is(&SETTINGS, bundle).then_some(Closed::Settings))
        .or_else(|| is(&COMMANDS, bundle).then_some(Closed::Commands))
}

impl Closed {
    pub fn why(self) -> &'static str {
        match self {
            Closed::Passwords => "Engine does not work in this app: it holds passwords. The user has to do this step.",
            Closed::Settings => "Engine does not work in this app: it holds the Mac's own settings. The user has to do this step.",
            Closed::Commands => "Engine does not work in this app: it can run commands. The user has to do this step.",
            Closed::Engine => "Engine never presses or types in its own windows: its permission cards are there. The user has to do this step.",
            Closed::Unknown => "Engine does not work in this app: macOS does not say which app it is. The user has to do this step.",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hands_stay_out_of_passwords_settings_and_apps_that_run_commands() {
        assert_eq!(to_hands("com.apple.passwords"), Some(Closed::Passwords));
        assert_eq!(to_hands("com.1password.1password"), Some(Closed::Passwords));
        assert_eq!(to_hands("com.apple.systempreferences"), Some(Closed::Settings));
        assert_eq!(to_hands("com.apple.Terminal"), Some(Closed::Commands));
        assert_eq!(to_hands("com.jetbrains.WebStorm"), Some(Closed::Commands));
        assert_eq!(to_hands("com.agentic.overlay"), Some(Closed::Engine));
        assert_eq!(to_hands(""), Some(Closed::Unknown));
        assert_eq!(to_hands("com.apple.Notes"), None);
    }

    #[test]
    fn eyes_stay_out_of_passwords_only() {
        assert_eq!(to_eyes("com.bitwarden.desktop"), Some(Closed::Passwords));
        assert_eq!(to_eyes("com.apple.systempreferences"), None);
        assert_eq!(to_eyes("com.apple.Terminal"), None);
        assert_eq!(to_eyes("com.agentic.overlay"), None);
    }
}
