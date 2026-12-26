//! Composition-root pins: the single-instance identity and the hook
//! delegation that `run()` wires into Rune. The second-launch handoff itself
//! lives in `rune::single_instance` (OS named pipe / unix socket); claiming it
//! from tests would grab a machine-wide lock and race a real running app, so
//! only the identifier and the routing this crate owns are pinned here.

use super::*;
use crate::shell::test_support::{cleanup, temp_dir};
use rune::Tx;

fn state_with_home(home: &std::path::Path) -> State {
    let mut state = State::new();
    state.locale = crate::i18n::Locale::En;
    state.daemon = Some(crate::shell::DaemonHandle::new(
        crate::shell::DaemonLauncherOptions {
            home_dir: Some(home.to_path_buf()),
            ..Default::default()
        },
    ));
    state
}

#[test]
fn app_id_pins_the_single_instance_identity() {
    // This exact string keys rune::set_app_id, rune::single_instance and the
    // tray spec; changing it would let two builds run side by side and orphan
    // the existing background-close marker conventions.
    assert_eq!(APP_ID, "com.mondchat.jadekaninchen");
}

#[test]
fn bundled_tray_icon_decodes() {
    // install_tray only runs with a real window, so a bad icon would otherwise surface at launch.
    assert!(TrayIcon::from_png(TRAY_PNG).is_ok());
}

#[test]
fn close_request_hook_routes_to_the_marker_aware_action() {
    let home = temp_dir("app-close-hook");
    let mut state = state_with_home(&home);
    // Same decision table as actions::request_window_close, asserted through
    // the hook run() actually registers: no marker asks, marker hides, quit wins.
    assert_eq!(
        on_close_request(&mut state, &mut Tx::default()),
        CloseResponse::Defer
    );
    assert!(state.close_confirm);

    std::fs::write(home.join("background-close-confirmed"), "x\n").expect("write marker");
    state.close_confirm = false;
    assert_eq!(
        on_close_request(&mut state, &mut Tx::default()),
        CloseResponse::Defer
    );
    assert!(!state.close_confirm);

    state.quitting = true;
    assert_eq!(
        on_close_request(&mut state, &mut Tx::default()),
        CloseResponse::Close
    );
    cleanup(&home);
}

#[test]
fn reopen_activation_needs_a_window_handle() {
    let mut state = State::new();
    // A visible window handles activation itself.
    assert!(!on_reopen(&mut state, true, &mut Tx::default()));
    // Without an app handle (second-instance signal in a headless shell)
    // there is nothing to bring forward, and the hook must say so.
    assert!(!on_reopen(&mut state, false, &mut Tx::default()));
}

#[test]
fn quit_request_is_never_deferred_by_the_shell() {
    let mut state = State::new();
    assert!(matches!(
        on_quit_request(&mut state, &mut Tx::default()),
        QuitResponse::Quit
    ));
}

#[test]
fn persona_shortcuts_route_navigation_and_save() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "overview");
    let mut tx = Tx::default();

    assert!(on_key(
        &mut state,
        &KeyEvent {
            key: Key::Command('3'),
            mods: rune::Mods::default(),
        },
        &mut tx,
    ));
    assert_eq!(state.view, crate::state::ViewKey::Persona);

    state.persona_form.sub_view = crate::forms::PersonaSubView::Detail;
    state.persona_form.name.replace_text("");
    assert!(on_key(
        &mut state,
        &KeyEvent {
            key: Key::Command('s'),
            mods: rune::Mods::default(),
        },
        &mut tx,
    ));
    assert!(state.persona_form.field_errors.contains_key("name"));

    // Reset draft before checking shifted preset/settings shortcuts.
    state.persona_form.baseline = None;
    assert!(on_key(
        &mut state,
        &KeyEvent {
            key: Key::Command('4'),
            mods: rune::Mods::default(),
        },
        &mut tx,
    ));
    assert_eq!(state.view, crate::state::ViewKey::Presets);
    assert!(on_key(
        &mut state,
        &KeyEvent {
            key: Key::Command('5'),
            mods: rune::Mods::default(),
        },
        &mut tx,
    ));
    assert_eq!(state.view, crate::state::ViewKey::Settings);
}
