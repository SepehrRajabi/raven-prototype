//! `raven-startup-window key=value…`: shows one problem and says by its exit code what the
//! person chose. Called by infra/release/linux/raven-startup.sh.

#[path = "../../src/startup_window.rs"]
mod startup_window;

use startup_window::{Choice, Problem};

/// Not 0, 1 or 127, which a program that could not run ends with.
const RETRY: i32 = 10;
const CLOSE: i32 = 11;
const NO_WINDOW: i32 = 12;

fn main() {
    let mut problem = Problem::default();
    for argument in std::env::args().skip(1) {
        let Some((key, value)) = argument.split_once('=') else { continue };
        let value = value.to_string();
        match key {
            "title" => problem.title = value,
            "cause" => problem.cause = value,
            "fix" => problem.fix = value,
            "command" => problem.command = value,
            "detail" => problem.detail = value,
            _ => {}
        }
    }
    std::process::exit(match startup_window::ask(problem) {
        Some(Choice::Retry) => RETRY,
        Some(_) => CLOSE,
        None => NO_WINDOW,
    });
}
