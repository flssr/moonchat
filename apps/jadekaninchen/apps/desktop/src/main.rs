#![forbid(unsafe_code)]
// A console build opens a terminal window next to the app, and closing it kills the app.
// Debug builds keep the console for log output.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    jadekaninchen_desktop::app::run();
}
