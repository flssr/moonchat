//! Rune app wiring: single instance, tray, close-to-tray consent, quit cleanup
//! and the headless-testable scene setup.

use crate::actions;
use crate::forms::SettingsTab;
use crate::state::{self, State, TRAY_OPEN_ACTION, TRAY_QUIT_ACTION};
use crate::views;
use rune::{
    App, AppHandle, AppSpec, CloseResponse, Key, KeyEvent, QuitCleanup, QuitResponse, Tray,
    TrayEvent, TrayIcon, TraySpec, Tx, WindowHandle,
};

pub const APP_ID: &str = "com.mondchat.jadekaninchen";
pub const WINDOW_TITLE: &str = "Jadekaninchen";
pub const WINDOW_SIZE: (f32, f32) = (1140.0, 780.0);
pub const MIN_WINDOW_SIZE: (f32, f32) = (880.0, 600.0);

/// The 32px image of `assets/icon.ico`, extracted by `build.rs`.
const TRAY_PNG: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/tray.png"));
/// Must match `GROUP_ID` in `build.rs`.
#[cfg(windows)]
const ICON_RESOURCE_ID: u16 = 1;

fn install_tray(handle: AppHandle<State>) {
    // The ready hook runs before any queued state update, so labels resolve
    // from the same persisted-or-system locale that State::new hydrates.
    let (locale, _) = state::startup_locale();
    let icon = TrayIcon::from_png(TRAY_PNG).expect("bundled tray icon is a valid PNG");
    let spec = TraySpec::new(APP_ID, WINDOW_TITLE, icon)
        .tooltip(WINDOW_TITLE)
        .menu(state::tray_menu(locale));
    let tray_handle = handle.clone();
    match Tray::new(spec, move |event: TrayEvent| match event {
        TrayEvent::Activate { .. } => {
            tray_handle.open();
        }
        TrayEvent::Menu(id) if id == TRAY_OPEN_ACTION => {
            tray_handle.open();
        }
        TrayEvent::Menu(id) if id == TRAY_QUIT_ACTION => {
            tray_handle.update(|s, _| {
                s.quitting = true;
            });
            tray_handle.quit();
        }
        _ => {}
    }) {
        // State owns the live tray so a locale change can relabel the menu;
        // dropping State at app teardown removes the icon.
        Ok(tray) => handle.update(move |s, _| s.tray = Some(tray)),
        Err(err) => {
            eprintln!("jadekaninchen: tray unavailable: {err}");
        }
    }
}

fn on_window_hook(handle: AppHandle<State>, window: &WindowHandle) {
    let win = window.clone();
    handle.update(move |s, _| {
        s.window_handle = Some(win.clone());
    });
}

fn on_ready_hook(handle: AppHandle<State>) -> impl FnMut(&WindowHandle) + 'static {
    move |_window: &WindowHandle| {
        if !rune::is_headless() {
            install_tray(handle.clone());
            actions::start_calls_watch(handle.clone());
        }
        actions::boot_daemon(handle.clone());
    }
}

fn on_close_request(s: &mut State, _tx: &mut Tx) -> CloseResponse {
    actions::request_window_close(s)
}

fn on_quit_request(_s: &mut State, _tx: &mut Tx) -> QuitResponse {
    QuitResponse::Quit
}

fn on_quit_cleanup(s: &mut State, cleanup: QuitCleanup, _tx: &mut Tx) {
    actions::shutdown_daemon_cleanup(s, cleanup);
}

fn on_quit(s: &mut State, _tx: &mut Tx) {
    actions::shutdown_daemon_sync(s);
}

fn on_reopen(s: &mut State, has_visible: bool, _tx: &mut Tx) -> bool {
    if has_visible {
        return false;
    }
    if let Some(handle) = &s.app_handle {
        handle.open();
        return true;
    }
    false
}

pub fn on_key(s: &mut State, ev: &KeyEvent, tx: &mut Tx) -> bool {
    // Navigation behind an open dialog would silently change what it applies to.
    if (s.quick_add_open || s.guide_open() || s.pending_nav.is_some())
        && matches!(
            &ev.key,
            Key::Command('k' | '1' | '2' | '3' | '4' | '5' | ',' | 'b' | 'j' | 's')
        )
    {
        return true;
    }
    match &ev.key {
        Key::Text(chunk)
            if chunk == "/"
                && s.logs_form.open
                && !s.command_open
                && !s.connection_open
                && s.recovery.is_none()
                && !s.close_confirm =>
        {
            tx.focus("logs-keyword", true);
            true
        }
        Key::Command('k') => {
            actions::toggle_command_palette(s);
            true
        }
        Key::Command('1') => {
            actions::request_view(s, crate::state::ViewKey::Overview);
            true
        }
        Key::Command('2') => {
            actions::request_view(s, crate::state::ViewKey::Conversations);
            true
        }
        Key::Command('3') => {
            actions::request_view(s, crate::state::ViewKey::Persona);
            true
        }
        Key::Command('4') => {
            actions::request_view(s, crate::state::ViewKey::Presets);
            true
        }
        Key::Command('5') | Key::Command(',') => {
            actions::request_view(s, crate::state::ViewKey::Settings);
            true
        }
        Key::Command('b') => {
            actions::toggle_rail(s);
            true
        }
        Key::Command('j') => {
            actions::toggle_logs_drawer(s);
            true
        }
        Key::Command('s') => {
            if s.view == crate::state::ViewKey::Presets {
                actions::save_harness_profile(s);
                return true;
            }
            if s.view == crate::state::ViewKey::Settings {
                if s.settings.tab == SettingsTab::General || s.settings.tab == SettingsTab::Runtime
                {
                    actions::save_settings(s);
                    return true;
                }
                return true;
            }
            if s.view == crate::state::ViewKey::Conversations {
                actions::save_memory_files(s);
                return true;
            }
            if s.view == crate::state::ViewKey::Persona
                && s.persona_form.sub_view == crate::forms::PersonaSubView::Detail
            {
                actions::save_persona(s, false);
                return true;
            }
            if s.view == crate::state::ViewKey::Overview
                && s.overview_sub_view == crate::state::OverviewSubView::Detail
            {
                actions::save_account_detail(s);
                return true;
            }
            false
        }
        Key::Escape => {
            if s.command_open {
                actions::close_command_palette(s);
                return true;
            }
            if s.connection_open {
                actions::close_connection_drawer(s);
                return true;
            }
            if s.recovery.is_some() || s.close_confirm {
                return true;
            }
            if s.logs_form.open {
                actions::close_logs_drawer(s);
                return true;
            }
            if !s.checked_accounts.is_empty() {
                actions::clear_checked_accounts(s);
                return true;
            }
            if s.view == crate::state::ViewKey::Persona
                && s.persona_form.sub_view == crate::forms::PersonaSubView::Gallery
            {
                if s.persona_form.context_menu.is_some() {
                    actions::close_persona_context_menu(s);
                    return true;
                }
                if s.persona_form.busy.is_empty() {
                    if s.persona_form.delete_confirm_id.is_some() {
                        actions::cancel_persona_delete(s);
                        return true;
                    }
                    if s.persona_form.batch_mode {
                        if s.persona_form.batch_confirming {
                            actions::cancel_persona_batch_delete(s);
                        } else {
                            actions::exit_persona_batch_mode(s);
                        }
                        return true;
                    }
                }
            }
            false
        }
        _ => false,
    }
}

pub fn run() {
    rune::set_app_id(APP_ID);
    let headless = rune::is_headless();
    if !headless && !rune::single_instance(APP_ID) {
        return;
    }
    // Rune leaves windows on the default Windows icon unless told which resource to use.
    #[cfg(windows)]
    rune::set_app_icon_resource(ICON_RESOURCE_ID);
    let spec = AppSpec::<State> {
        min_size: Some(MIN_WINDOW_SIZE),
        on_key: Some(on_key),
        scenes: &[
            ("default", |_| {}),
            ("onboarding", |s| crate::demo::apply_scene(s, "onboarding")),
            ("overview", |s| crate::demo::apply_scene(s, "overview")),
            ("quick-add", |s| crate::demo::apply_scene(s, "quick-add")),
            ("guide", |s| crate::demo::apply_scene(s, "guide")),
            ("detail", |s| crate::demo::apply_scene(s, "detail")),
            ("conversations", |s| {
                crate::demo::apply_scene(s, "conversations")
            }),
            ("persona", |s| crate::demo::apply_scene(s, "persona")),
            ("calls", |s| crate::demo::apply_scene(s, "calls")),
            ("calls-de", |s| crate::demo::apply_scene(s, "calls-de")),
            ("presets", |s| crate::demo::apply_scene(s, "presets")),
            ("harnesses", |s| crate::demo::apply_scene(s, "presets")),
            ("settings", |s| crate::demo::apply_scene(s, "settings")),
            ("logs", |s| crate::demo::apply_scene(s, "logs")),
            ("palette", |s| crate::demo::apply_scene(s, "palette")),
            ("connection", |s| crate::demo::apply_scene(s, "connection")),
            ("recovery", |s| crate::demo::apply_scene(s, "recovery")),
            ("dark", |s| crate::demo::apply_scene(s, "dark")),
            ("light", |s| crate::demo::apply_scene(s, "light")),
        ],
        ..AppSpec::new(WINDOW_TITLE, WINDOW_SIZE, State::new, views::view)
    };

    let app = App::new(spec)
        .keep_running()
        .on_close_request(on_close_request)
        .on_quit_request(on_quit_request)
        .on_quit_cleanup(std::time::Duration::from_secs(8), on_quit_cleanup)
        .on_quit(on_quit)
        .on_reopen(on_reopen);
    let handle = app.handle();
    let init_handle = handle.clone();
    let ready_handle = handle.clone();
    let window_handle = handle.clone();

    app.init(move || {
        let mut s = State::new();
        let waker_handle = init_handle.clone();
        s.image_cache = rune::ImageCache::new(std::sync::Arc::new(move || {
            waker_handle.update(|_, _| {});
        }));
        s.app_handle = Some(init_handle.clone());
        s
    })
    .on_window(move |window: &WindowHandle| {
        on_window_hook(window_handle.clone(), window);
    })
    .on_ready(on_ready_hook(ready_handle))
    .run();
}

#[cfg(test)]
#[path = "app_tests.rs"]
mod tests;
