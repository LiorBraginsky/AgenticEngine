#[cfg(any(target_os = "macos", test))]
mod geometry;
#[cfg(any(target_os = "macos", test))]
mod wire;

#[cfg(target_os = "macos")]
mod accessibility;
#[cfg(target_os = "macos")]
mod eyes;
#[cfg(target_os = "macos")]
mod frames;
#[cfg(target_os = "macos")]
mod serve;

#[cfg(target_os = "macos")]
fn main() {
    serve::run();
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("screen-helper works on macOS only");
    std::process::exit(1);
}
