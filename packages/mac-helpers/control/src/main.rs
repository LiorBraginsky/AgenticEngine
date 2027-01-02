#[cfg(any(target_os = "macos", test))]
mod calls;
#[cfg(any(target_os = "macos", test))]
mod drafts;
#[cfg(any(target_os = "macos", test))]
mod edits;
#[cfg(any(target_os = "macos", test))]
mod listing;
#[cfg(any(target_os = "macos", test))]
mod page;
#[cfg(any(target_os = "macos", test))]
mod place;
#[cfg(any(target_os = "macos", test))]
mod rpc;

#[cfg(target_os = "macos")]
mod forward;
#[cfg(target_os = "macos")]
mod hands;
#[cfg(target_os = "macos")]
mod input;
#[cfg(target_os = "macos")]
mod second_look;

#[cfg(target_os = "macos")]
fn main() {
    use std::io::{stdin, stdout, BufRead, Write};

    let (send, lines) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in stdin().lock().lines().map_while(Result::ok).filter(|l| !l.trim().is_empty()) {
            if send.send((line, std::time::Instant::now())).is_err() {
                return;
            }
        }
        std::process::exit(0);
    });
    let mut hands = hands::Hands::new();
    for (line, asked_at) in lines {
        let answer = objc2::rc::autoreleasepool(|_| rpc::answer(&line, &mut |call| hands.act(call, asked_at)));
        let Some(answer) = answer else { continue };
        let mut out = stdout().lock();
        if writeln!(out, "{answer}").and_then(|()| out.flush()).is_err() {
            return;
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("mac-control works on macOS only");
    std::process::exit(1);
}
