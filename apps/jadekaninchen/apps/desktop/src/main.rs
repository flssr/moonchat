#![forbid(unsafe_code)]
// A console build opens a terminal window next to the app, and closing it kills the app.
// Debug builds keep the console for log output.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Library-facing helpers and re-exports are compiled into the bin tip crate under `hot`.
#![cfg_attr(feature = "hot", allow(dead_code, unused_imports))]

// dx --hot-patch only patches the binary tip crate, so under `--features hot`
// compile the module tree directly into the bin target instead of calling the rlib.
#[cfg(feature = "hot")]
mod actions;
#[cfg(feature = "hot")]
mod app;
#[cfg(feature = "hot")]
mod demo;
#[cfg(feature = "hot")]
mod format;
#[cfg(feature = "hot")]
mod forms;
#[cfg(feature = "hot")]
mod i18n;
#[cfg(feature = "hot")]
mod logic;
#[cfg(feature = "hot")]
mod model;
#[cfg(feature = "hot")]
mod prefs;
#[cfg(feature = "hot")]
mod shell;
#[cfg(feature = "hot")]
mod state;
#[cfg(feature = "hot")]
mod theme;
#[cfg(feature = "hot")]
mod ui;
#[cfg(feature = "hot")]
mod views;

fn main() {
    #[cfg(feature = "hot")]
    app::run();
    #[cfg(not(feature = "hot"))]
    jadekaninchen_desktop::app::run();
}
