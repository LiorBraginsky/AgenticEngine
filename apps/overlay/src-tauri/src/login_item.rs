use std::fs;
use std::path::{Path, PathBuf};

pub const BUNDLE_ID: &str = "com.agentic.overlay";
pub const LABEL: &str = "com.agentic.overlay.login";

pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let app = contents.parent()?;
    let is_bundle = macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && app.extension()? == "app";
    is_bundle.then(|| app.to_path_buf())
}

pub fn is_stable_location(app: &Path) -> bool {
    let s = app.to_string_lossy();
    !s.starts_with("/Volumes/") && !s.contains("/AppTranslocation/")
}

pub fn plist_path(home: &Path) -> PathBuf {
    home.join("Library/LaunchAgents").join(format!("{LABEL}.plist"))
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn plist_xml(app: &Path) -> String {
    let app = xml_escape(&app.to_string_lossy());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/open</string>
    <string>{app}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>AssociatedBundleIdentifiers</key>
  <string>{BUNDLE_ID}</string>
</dict>
</plist>
"#
    )
}

pub fn is_enabled(home: &Path) -> bool {
    plist_path(home).is_file()
}

pub fn set_enabled(home: &Path, app: &Path, on: bool) -> std::io::Result<()> {
    let path = plist_path(home);
    if !on {
        return match fs::remove_file(&path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            r => r,
        };
    }
    let dir = path.parent().expect("plist path has a parent");
    fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(".{LABEL}.plist.tmp"));
    let _ = fs::remove_file(&tmp);
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o644);
    }
    {
        use std::io::Write;
        let mut f = opts.open(&tmp)?;
        f.write_all(plist_xml(app).as_bytes())?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o644))?;
    }
    fs::rename(&tmp, &path)
}

pub fn refresh(home: &Path, app: &Path) -> std::io::Result<()> {
    match fs::read_to_string(plist_path(home)) {
        Ok(current) if current != plist_xml(app) => set_enabled(home, app, true),
        _ => Ok(()),
    }
}

pub fn context() -> Option<(PathBuf, PathBuf)> {
    context_of(std::env::var("HOME").ok(), &std::env::current_exe().ok()?)
}

fn context_of(home: Option<String>, exe: &Path) -> Option<(PathBuf, PathBuf)> {
    let app = bundle_of(exe)?;
    is_stable_location(&app).then_some((PathBuf::from(home?), app))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundle_of_accepts_only_an_app_bundle() {
        assert_eq!(
            bundle_of(Path::new("/Applications/overlay.app/Contents/MacOS/overlay")),
            Some(PathBuf::from("/Applications/overlay.app"))
        );
        assert_eq!(bundle_of(Path::new("/repo/src-tauri/target/release/overlay")), None);
        assert_eq!(bundle_of(Path::new("/x/overlay.app/Contents/Resources/overlay")), None);
        assert_eq!(bundle_of(Path::new("/x/notanapp/Contents/MacOS/overlay")), None);
    }

    #[test]
    fn translocated_and_disk_image_bundles_are_not_stable() {
        assert!(is_stable_location(Path::new("/Applications/overlay.app")));
        assert!(is_stable_location(Path::new("/Users/l/code/target/release/bundle/macos/overlay.app")));
        assert!(!is_stable_location(Path::new("/Volumes/overlay/overlay.app")));
        assert!(!is_stable_location(Path::new(
            "/private/var/folders/x/T/AppTranslocation/ABC-123/d/overlay.app"
        )));
    }

    #[test]
    fn open_at_login_is_offered_only_to_an_installed_app() {
        let home = || Some("/Users/l".to_string());
        assert_eq!(
            context_of(home(), Path::new("/Applications/overlay.app/Contents/MacOS/overlay")),
            Some((PathBuf::from("/Users/l"), PathBuf::from("/Applications/overlay.app")))
        );
        assert_eq!(context_of(home(), Path::new("/repo/src-tauri/target/debug/overlay")), None);
        assert_eq!(context_of(home(), Path::new("/Volumes/overlay/overlay.app/Contents/MacOS/overlay")), None);
        assert_eq!(context_of(None, Path::new("/Applications/overlay.app/Contents/MacOS/overlay")), None);
    }

    #[test]
    fn refresh_repoints_an_enabled_agent_and_leaves_a_disabled_one_off() {
        let home = std::env::temp_dir().join(format!("login-item-refresh-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let old = Path::new("/Users/l/Downloads/overlay.app");
        let new = Path::new("/Applications/overlay.app");
        refresh(&home, new).unwrap();
        assert!(!is_enabled(&home));
        set_enabled(&home, old, true).unwrap();
        refresh(&home, new).unwrap();
        assert_eq!(fs::read_to_string(plist_path(&home)).unwrap(), plist_xml(new));
        let _ = fs::remove_dir_all(&home);
    }

    #[cfg(unix)]
    #[test]
    fn set_enabled_does_not_write_through_a_planted_temp_symlink() {
        let home = std::env::temp_dir().join(format!("login-item-symlink-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let dir = home.join("Library/LaunchAgents");
        fs::create_dir_all(&dir).unwrap();
        let target = home.join("victim.txt");
        fs::write(&target, "untouched").unwrap();
        std::os::unix::fs::symlink(&target, dir.join(format!(".{LABEL}.plist.tmp"))).unwrap();
        set_enabled(&home, Path::new("/Applications/overlay.app"), true).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "untouched");
        assert!(is_enabled(&home));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn plist_opens_the_bundle_and_escapes_the_path() {
        let xml = plist_xml(Path::new("/Users/a&b/<x>.app"));
        assert!(xml.contains("<string>/usr/bin/open</string>"));
        assert!(xml.contains("<string>/Users/a&amp;b/&lt;x&gt;.app</string>"));
        assert!(xml.contains(&format!("<string>{LABEL}</string>")));
        assert!(xml.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(xml.contains(&format!("<string>{BUNDLE_ID}</string>")));
    }

    #[cfg(unix)]
    #[test]
    fn the_agent_is_0644_even_under_a_stricter_umask() {
        let run = std::process::Command::new("/bin/sh")
            .args(["-c", "umask 077; exec \"$0\" \"$@\""])
            .arg(std::env::current_exe().unwrap())
            .args(["--exact", "login_item::tests::set_enabled_writes_then_removes_the_agent"])
            .output()
            .unwrap();
        let out = String::from_utf8_lossy(&run.stdout);
        assert!(out.contains("running 1 test"), "{out}");
        assert!(run.status.success(), "{out}");
    }

    #[test]
    fn set_enabled_writes_then_removes_the_agent() {
        let home = std::env::temp_dir().join(format!("login-item-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let app = Path::new("/Applications/overlay.app");
        assert!(!is_enabled(&home));
        set_enabled(&home, app, true).unwrap();
        assert!(is_enabled(&home));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(plist_path(&home)).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o644);
        }
        assert!(fs::read_to_string(plist_path(&home)).unwrap().contains("overlay.app"));
        set_enabled(&home, app, false).unwrap();
        assert!(!is_enabled(&home));
        set_enabled(&home, app, false).unwrap();
        let _ = fs::remove_dir_all(&home);
    }
}
