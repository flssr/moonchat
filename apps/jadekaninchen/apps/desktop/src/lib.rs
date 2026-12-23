#![forbid(unsafe_code)]

pub mod actions;
pub mod app;
pub mod demo;
pub mod format;
pub mod forms;
pub mod i18n;
pub mod logic;
pub mod model;
pub mod prefs;
pub mod shell;
pub mod state;
pub mod theme;
pub mod ui;
pub mod views;

#[cfg(test)]
#[path = "domain_property_tests.rs"]
mod domain_property_tests;
#[cfg(test)]
#[path = "property_tests.rs"]
mod property_tests;
#[cfg(test)]
#[path = "test_rng.rs"]
mod test_rng;
