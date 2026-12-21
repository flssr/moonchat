//! Settings view: General / Desktop / Runtime / Cost tabs with a sticky save bar.
use crate::actions;
use crate::forms::SettingsTab;
use crate::i18n::Locale;
use crate::logic::settings::{self as settings_logic, SettingsField, SettingsFieldError};
use crate::state::State;
use crate::theme::{
    self, Palette, RADIUS_LG, RADIUS_MD, RADIUS_SM, SPACE_1, SPACE_2, SPACE_3, SPACE_4, SPACE_5,
    SPACE_6,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::tok::TextStyle;
use rune::{col, el, row, text, Color, Cursor, El, ScrollSpec, Tx, TxHandler};
fn key_token(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let keep = ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.');
        out.push(if keep { ch } else { '-' });
    }
    if out.is_empty() {
        out.push_str("item");
    }
    out
}

fn tab_id(tab: SettingsTab) -> &'static str {
    match tab {
        SettingsTab::General => "general",
        SettingsTab::Desktop => "desktop",
        SettingsTab::Runtime => "runtime",
        SettingsTab::Cost => "cost",
    }
}

fn parse_settings_tab(id: &str) -> Option<SettingsTab> {
    match id {
        "general" => Some(SettingsTab::General),
        "desktop" => Some(SettingsTab::Desktop),
        "runtime" => Some(SettingsTab::Runtime),
        "cost" => Some(SettingsTab::Cost),
        _ => None,
    }
}

fn line(key: &str, message: String, role: &'static str, tone: Color) -> El {
    text(message)
        .key(key)
        .role(role)
        .font(theme::small())
        .color(tone)
        .wrap()
}

/// Entry point for the settings page.
pub fn settings_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let dirty = s
        .config
        .as_ref()
        .map(|config| s.settings.is_dirty(config, s.locale))
        .unwrap_or(false);
    let mut inner = col()
        .key("settings-inner")
        .w_full()
        .max_w(860.0)
        .self_center()
        .gap(SPACE_4)
        .child(settings_header(s, p, dirty))
        .child(settings_tabs(s, p));

    if s.pending_nav.is_some() && dirty {
        inner = inner.child(ui::inline_confirm(
            p,
            &s.t("settingsLeaveConfirm"),
            &s.t("settingsLeaveDiscard"),
            &s.t("settingsLeaveStay"),
            false,
            false,
            |s: &mut State, _tx: &mut Tx| actions::resolve_pending(s, true),
            |s: &mut State, _tx: &mut Tx| actions::resolve_pending(s, false),
        ));
    }

    let panel = if s.config.is_none() {
        settings_loading(s, p)
    } else {
        match s.settings.tab {
            SettingsTab::General => general_panel(s, p, overlays),
            SettingsTab::Desktop => desktop_panel(s, p),
            SettingsTab::Runtime => runtime_panel(s, p),
            SettingsTab::Cost => super::settings_cost::cost_panel(s, p),
        }
    };
    inner = inner.child(
        col()
            .key("settings-panel")
            .role("tabpanel")
            .w_full()
            .gap(SPACE_4)
            .child(panel),
    );

    let show_sticky = (dirty || s.settings.saving)
        && matches!(s.settings.tab, SettingsTab::General | SettingsTab::Runtime);
    if show_sticky {
        inner = inner.child(sticky_bar(s, p));
    } else if !s.settings.notice.is_empty() {
        inner = inner.child(line(
            "settings-notice",
            s.settings.notice.clone(),
            "status",
            p.success,
        ));
    }
    if !s.settings.error.is_empty() {
        inner = inner.child(line(
            "settings-error",
            s.settings.error.clone(),
            "alert",
            p.danger,
        ));
    }

    col()
        .key("settings-view")
        .w_full()
        .h_full()
        .min_h(0.0)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .padding(SPACE_6)
        .child(inner)
}

fn settings_header(s: &State, p: &Palette, dirty: bool) -> El {
    let heading = col()
        .key("settings-heading")
        .grow(1.0)
        .shrink()
        .gap(SPACE_1)
        .child(
            text(s.t("settingsPageTitle"))
                .key("settings-title")
                .role("heading")
                .level(1)
                .font(theme::display())
                .color(p.text),
        )
        .child(
            text(s.t("settingsPageDesc"))
                .key("settings-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    let mut head = row()
        .key("settings-head")
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(heading);
    if dirty {
        let badge =
            ui::badge(p, &s.t("settingsUnsaved"), BadgeTone::Warn).key("settings-dirty-badge");
        head = head.child(badge);
    }
    head
}

fn settings_tabs(s: &State, p: &Palette) -> El {
    let mut bar = row()
        .key("settings-tabs")
        .role("tablist")
        .w_full()
        .gap(SPACE_2)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .focus_group()
        .focus_follows();
    for tab in SettingsTab::ALL {
        let id = tab_id(tab);
        let active = s.settings.tab == tab;
        let tab_dirty = s
            .config
            .as_ref()
            .map(|config| s.settings.is_tab_dirty(config, tab, s.locale))
            .unwrap_or(false);
        let label = s.t(tab.label_key());
        let id_owned = id.to_string();
        let font = TextStyle::new(13.0, if active { 600.0 } else { 500.0 }).lh(18.0);
        let mut item = row()
            .key(format!("settings-tab-{id}"))
            .role("tab")
            .label(label.clone())
            .checked(active)
            .focus_selected(active)
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .h(36.0)
            .px(SPACE_3)
            .gap(6.0)
            .center_y()
            .radius(RADIUS_SM)
            .fill(Color::TRANSPARENT)
            .hover_fill(if active { Color::TRANSPARENT } else { p.hover })
            .press_fill(p.active)
            .border_sides(
                [0.0, 0.0, if active { 2.0 } else { 0.0 }, 0.0],
                if active { p.accent } else { Color::TRANSPARENT },
            )
            .focus_ring(2.0, -2.0, p.focus)
            .on_press(TxHandler::new(move |s: &mut State, _tx: &mut Tx| {
                if let Some(tab) = parse_settings_tab(&id_owned) {
                    actions::request_settings_tab(s, tab);
                }
            }))
            .child(
                text(label)
                    .key("label")
                    .font(font)
                    .color(if active {
                        p.accent_text
                    } else {
                        p.text_secondary
                    })
                    .a11y_hidden(),
            );
        if tab_dirty {
            let dot = el()
                .key("dot")
                .size(6.0, 6.0)
                .radius(3.0)
                .fill(p.warn)
                .a11y_hidden();
            item = item.description(s.t("settingsUnsaved")).child(dot);
        }
        bar = bar.child(item);
    }
    bar
}

fn settings_loading(s: &State, p: &Palette) -> El {
    let mut loading = col()
        .key("settings-loading")
        .role("status")
        .label(s.t("loadingWorkspace"))
        .w_full()
        .gap(SPACE_3)
        .padding(SPACE_5)
        .radius(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border);
    for _ in 0..4 {
        loading = loading.child(ui::skeleton(p, 10.0, 34.0).w_frac(1.0));
    }
    loading
}

fn error_for(s: &State, errors: &[SettingsFieldError], field: SettingsField) -> Option<String> {
    if !s.settings.show_errors {
        return None;
    }
    errors
        .iter()
        .find(|entry| entry.field == field)
        .map(|entry| s.t(entry.message_key))
}

fn panel_errors(s: &State) -> Vec<SettingsFieldError> {
    if s.settings.show_errors {
        settings_logic::settings_errors(&s.settings.to_draft())
    } else {
        Vec::new()
    }
}

// Immediate-mode view helper passes each primitive directly; a parameter struct would churn every call site.
#[allow(clippy::too_many_arguments)]
fn input_field(
    p: &Palette,
    key: &str,
    label: &str,
    placeholder: &str,
    edit: &rune::TextEdit,
    access: impl for<'a> Fn(&'a mut State) -> &'a mut rune::TextEdit + 'static,
    hint: Option<&str>,
    error: Option<&str>,
) -> El {
    let input = ui::text_input_control(p, key, edit, access, placeholder, false, ());
    ui::field(p, label, hint, error, input)
}

fn general_panel(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let errors = panel_errors(s);

    let tz_label = s.t("timezone");
    let tz_hint = s.t("timezoneHint");
    let tz_error = error_for(s, &errors, SettingsField::Timezone);
    let tz_input = ui::text_input_control(
        p,
        "settings-timezone",
        &s.settings.timezone,
        |s: &mut State| &mut s.settings.timezone,
        settings_logic::TIMEZONE_PRESETS[0],
        false,
        (),
    )
    .label(tz_label.clone());
    let tz_field = ui::field(
        p,
        &tz_label,
        Some(tz_hint.as_str()),
        tz_error.as_deref(),
        tz_input,
    )
    .key("settings-timezone-input-field");
    let current_tz = s.settings.timezone.text.trim().to_string();
    let mut presets = row()
        .key("settings-timezone-presets")
        .w_full()
        .gap(6.0)
        .flex_wrap();
    for preset in settings_logic::TIMEZONE_PRESETS {
        let variant = if current_tz == preset {
            ButtonVariant::Primary
        } else {
            ButtonVariant::Secondary
        };
        let preset_key = format!("settings-timezone-preset-{}", key_token(preset));
        let preset_owned = preset.to_string();
        presets = presets.child(ui::button(
            p,
            &preset_key,
            preset,
            variant,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| {
                s.settings.timezone.replace_text(preset_owned.clone());
                s.settings.notice.clear();
            },
        ));
    }
    let timezone_block = col()
        .key("settings-timezone-field")
        .w_full()
        .gap(SPACE_2)
        .child(tz_field)
        .child(presets);

    let language_label = s.t("language");
    let language_hint = s.t("settingsLanguageHint");
    let locale_options: Vec<(&'static str, &'static str)> =
        Locale::ALL.iter().map(|l| (l.code(), l.label())).collect();
    let current_locale = Locale::normalize(Some(s.settings.language.as_str())).unwrap_or(s.locale);
    let language_select = ui::select_field(
        p,
        "settings-language",
        current_locale.label(),
        s.settings_language_open,
        &locale_options,
        |s: &mut State, _tx: &mut Tx| s.settings_language_open = !s.settings_language_open,
        |s: &mut State, _tx: &mut Tx, id: &str| {
            s.settings.language = id.to_string();
            s.settings.notice.clear();
        },
        |s: &mut State, _tx: &mut Tx| s.settings_language_open = false,
        overlays,
    );
    let language_field = ui::field(
        p,
        &language_label,
        Some(language_hint.as_str()),
        None,
        language_select,
    )
    .key("settings-language-field");

    let api_label = s.t("defaultApiBase");
    let api_hint = s.t("settingsApiBaseHint");
    let api_error = error_for(s, &errors, SettingsField::DefaultApiBase);
    let api_field = input_field(
        p,
        "settings-default-api-base",
        &api_label,
        "https://api.mondchat.com",
        &s.settings.default_api_base,
        |s: &mut State| &mut s.settings.default_api_base,
        Some(api_hint.as_str()),
        api_error.as_deref(),
    )
    .key("settings-api-base-field");

    let ws_label = s.t("workspaceRoot");
    let ws_hint = s.t("workspaceRootHint");
    let ws_placeholder = s.t("onboardingWorkspaceDefault");
    let ws_input = ui::text_input_control(
        p,
        "settings-workspace",
        &s.settings.workspace_root,
        |s: &mut State| &mut s.settings.workspace_root,
        &ws_placeholder,
        false,
        (),
    )
    .label(ws_label.clone());
    let pick_button = ui::button(
        p,
        "settings-workspace-pick",
        &s.t("workspacePickBtn"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        true,
        |s: &mut State, tx: &mut Tx| {
            actions::pick_workspace_folder(s, tx, actions::WorkspaceTarget::Settings);
        },
    );
    let can_clear = !s.settings.workspace_root.text.trim().is_empty();
    let clear_button = ui::button(
        p,
        "settings-workspace-clear",
        &s.t("workspaceClearBtn"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        can_clear,
        |s: &mut State, _tx: &mut Tx| {
            s.settings.workspace_root.replace_text("");
            s.settings.notice.clear();
        },
    );
    let ws_row = row()
        .key("settings-workspace-row")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(
            row()
                .key("settings-workspace-input-wrap")
                .grow(1.0)
                .min_w(0.0)
                .child(ws_input),
        )
        .child(pick_button)
        .child(clear_button);
    let ws_field = ui::field(p, &ws_label, Some(ws_hint.as_str()), None, ws_row)
        .key("settings-workspace-field");

    ui::card(
        p,
        "settings-general-card",
        None,
        None,
        None,
        vec![timezone_block, language_field, api_field, ws_field],
    )
}

fn desktop_panel(s: &State, p: &Palette) -> El {
    let mut panel = col().key("settings-panel-desktop").w_full().gap(SPACE_4);

    if s.settings.auto_launch_supported {
        let auto_launch_hint = s.t("autoLaunchHint");
        let mut children: Vec<El> = vec![ui::switch_setting_row(
            p,
            "settings-auto-launch",
            &s.t("autoLaunchLabel"),
            Some(auto_launch_hint.as_str()),
            s.settings.auto_launch,
            !s.settings.auto_launch_busy,
            |s: &mut State, _tx: &mut Tx| {
                let next = !s.settings.auto_launch;
                actions::set_auto_launch(s, next);
            },
        )];
        if s.settings.auto_launch_busy {
            children.push(
                row()
                    .key("settings-auto-launch-busy")
                    .role("status")
                    .gap(SPACE_2)
                    .center_y()
                    .child(ui::spinner(p, 14.0))
                    .child(
                        text(s.t("busy"))
                            .font(theme::small())
                            .color(p.text_secondary),
                    ),
            );
        }
        if !s.settings.auto_launch_notice.is_empty() {
            children.push(line(
                "settings-auto-launch-notice",
                s.settings.auto_launch_notice.clone(),
                "status",
                p.success,
            ));
        }
        if !s.settings.desktop_error.is_empty() {
            children.push(line(
                "settings-desktop-error",
                s.settings.desktop_error.clone(),
                "alert",
                p.danger,
            ));
        }
        panel = panel.child(ui::card(
            p,
            "settings-auto-launch-card",
            None,
            None,
            None,
            children,
        ));
    }

    let version = if !s.app_version.is_empty() {
        s.app_version.clone()
    } else {
        s.runtime_info
            .as_ref()
            .map(|info| info.version.clone())
            .unwrap_or_default()
    };
    let version_text = if version.is_empty() {
        "—".to_string()
    } else {
        format!("v{version}")
    };
    let version_label = s.t("appVersionLabel");
    let version_intro = s.tf("appVersionText", &[("label", &version_label)]);
    let mut app_children: Vec<El> = vec![row()
        .key("settings-app-version")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(text(version_intro).font(theme::body()).color(p.text))
        .child(
            text(version_text)
                .key("settings-app-version-value")
                .font(theme::mono())
                .color(p.text_secondary),
        )];

    if let Some(result) = &s.settings.update_result {
        match result.status.as_str() {
            "up-to-date" => {
                let message = s.tf("updateUpToDate", &[("version", &result.current_version)]);
                app_children.push(line("settings-update-result", message, "status", p.success));
            }
            "available" => {
                let message = s.tf(
                    "updateAvailable",
                    &[
                        ("latest", &result.latest_version),
                        ("current", &result.current_version),
                    ],
                );
                app_children.push(line(
                    "settings-update-result",
                    message,
                    "status",
                    p.accent_text,
                ));
            }
            "error" => {
                let detail = result.message.clone().unwrap_or_default();
                let message = s.tf("updateError", &[("message", &detail)]);
                app_children.push(line("settings-update-result", message, "alert", p.danger));
            }
            _ => {}
        }
    }

    let mut update_actions = row()
        .key("settings-update-actions")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap();
    if let Some(result) = &s.settings.update_result {
        if result.status == "available" {
            if let Some(url) = result
                .download_url
                .as_deref()
                .filter(|url| !url.trim().is_empty())
            {
                let url_owned = url.to_string();
                update_actions = update_actions.child(ui::button_with_icon(
                    p,
                    "settings-update-download",
                    "download",
                    &s.t("updateDownload"),
                    ButtonVariant::Primary,
                    ButtonSize::Sm,
                    true,
                    move |s: &mut State, tx: &mut Tx| {
                        actions::open_external_url(s, tx, &url_owned);
                    },
                ));
            }
        }
    }
    let check_label = if s.settings.checking_update {
        s.t("checkingUpdates")
    } else {
        s.t("checkUpdatesBtn")
    };
    update_actions = update_actions.child(ui::button(
        p,
        "settings-check-updates",
        &check_label,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !s.settings.checking_update,
        |s: &mut State, _tx: &mut Tx| actions::check_updates_now(s),
    ));
    app_children.push(update_actions);

    let desktop_title = s.t("desktopAppSection");
    panel = panel.child(ui::card(
        p,
        "settings-desktop-app-card",
        Some(desktop_title.as_str()),
        None,
        None,
        app_children,
    ));
    panel
}

fn runtime_panel(s: &State, p: &Palette) -> El {
    let errors = panel_errors(s);
    let draft = s.settings.to_draft();
    let debounce_value = settings_logic::format_duration_human(draft.debounce_ms as f64, s.locale);
    let chunk_value = settings_logic::format_duration_human(draft.chunk_pause_ms as f64, s.locale);
    let backlog_value =
        settings_logic::format_duration_human(draft.backlog_threshold_ms as f64, s.locale);
    let debounce_hint = s.tf("settingsDebounceHint", &[("value", &debounce_value)]);
    let chunk_hint = s.tf("settingsChunkPauseHint", &[("value", &chunk_value)]);
    let backlog_hint = s.tf("settingsBacklogHint", &[("value", &backlog_value)]);

    let debounce_error = error_for(s, &errors, SettingsField::DebounceMs);
    let debounce_field = input_field(
        p,
        "settings-debounce-ms",
        &s.t("debounceMs"),
        "3000",
        &s.settings.debounce_ms,
        |s: &mut State| &mut s.settings.debounce_ms,
        Some(debounce_hint.as_str()),
        debounce_error.as_deref(),
    );
    let chunk_error = error_for(s, &errors, SettingsField::ChunkPauseMs);
    let chunk_field = input_field(
        p,
        "settings-chunk-pause-ms",
        &s.t("chunkPauseMs"),
        "400",
        &s.settings.chunk_pause_ms,
        |s: &mut State| &mut s.settings.chunk_pause_ms,
        Some(chunk_hint.as_str()),
        chunk_error.as_deref(),
    );
    let backlog_error = error_for(s, &errors, SettingsField::BacklogThresholdMs);
    let backlog_field = input_field(
        p,
        "settings-backlog-threshold-ms",
        &s.t("backlogThresholdMs"),
        "1800000",
        &s.settings.backlog_threshold_ms,
        |s: &mut State| &mut s.settings.backlog_threshold_ms,
        Some(backlog_hint.as_str()),
        backlog_error.as_deref(),
    );
    let params = col()
        .key("settings-runtime-params")
        .w_full()
        .gap(SPACE_3)
        .child(debounce_field)
        .child(chunk_field)
        .child(backlog_field);

    let open = s.settings.runtime_open;
    let advanced_toggle = row()
        .key("settings-runtime-advanced")
        .role("button")
        .label(s.t("settingsAdvancedRuntime"))
        .expanded(open)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(36.0)
        .gap(SPACE_2)
        .center_y()
        .radius(RADIUS_MD)
        .fill(Color::TRANSPARENT)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, -2.0, p.focus)
        .on_press(TxHandler::new(|s: &mut State, _tx: &mut Tx| {
            s.settings.runtime_open = !s.settings.runtime_open;
        }))
        .child(
            ui::icon(
                p,
                if open {
                    "chevron-down"
                } else {
                    "chevron-right"
                },
            )
            .key("chevron"),
        )
        .child(
            text(s.t("settingsAdvancedRuntime"))
                .key("label")
                .font(theme::subheading())
                .color(p.text),
        );
    let mut advanced_children = vec![advanced_toggle];
    if open {
        advanced_children.push(params);
    }
    let advanced_card = ui::card(
        p,
        "settings-runtime-advanced-card",
        None,
        None,
        None,
        advanced_children,
    );

    let mut info_children = col().key("settings-runtime-kv").w_full().gap(SPACE_2);
    if let Some(info) = &s.runtime_info {
        let version = if info.version.is_empty() {
            s.app_version.clone()
        } else {
            info.version.clone()
        };
        info_children = info_children
            .child(kv_row(
                p,
                "settings-runtime-pid",
                &s.t("runtimePid"),
                &info.pid.to_string(),
            ))
            .child(kv_row(
                p,
                "settings-runtime-home",
                &s.t("runtimeHome"),
                &info.home_dir,
            ))
            .child(kv_row(
                p,
                "settings-runtime-uptime",
                &s.t("runtimeUptime"),
                &settings_logic::format_duration_human(info.uptime_sec * 1000.0, s.locale),
            ))
            .child(kv_row(
                p,
                "settings-runtime-version",
                &s.t("appVersionLabel"),
                &format!("v{version}"),
            ));
    } else {
        info_children = info_children.child(
            text(s.t("settingsRuntimeUnavailable"))
                .key("settings-runtime-unavailable")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }
    let runtime_title = s.t("runtimeInfo");
    let info_open = s.settings.runtime_info_open;
    let info_toggle = row()
        .key("settings-runtime-info-toggle")
        .role("button")
        .label(runtime_title.clone())
        .expanded(info_open)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(36.0)
        .gap(SPACE_2)
        .center_y()
        .radius(RADIUS_MD)
        .fill(Color::TRANSPARENT)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, -2.0, p.focus)
        .on_press(TxHandler::new(|s: &mut State, _tx: &mut Tx| {
            s.settings.runtime_info_open = !s.settings.runtime_info_open;
        }))
        .child(
            ui::icon(
                p,
                if info_open {
                    "chevron-down"
                } else {
                    "chevron-right"
                },
            )
            .key("chevron"),
        )
        .child(
            text(runtime_title.clone())
                .key("label")
                .font(theme::subheading())
                .color(p.text)
                .a11y_hidden(),
        );
    let mut info_children_list = vec![info_toggle];
    if info_open {
        info_children_list.push(info_children);
    }
    let info_card = ui::card(
        p,
        "settings-runtime-info-card",
        None,
        None,
        None,
        info_children_list,
    );

    col()
        .key("settings-panel-runtime")
        .w_full()
        .gap(SPACE_4)
        .child(
            text(s.t("settingsRuntimeDesc"))
                .key("settings-runtime-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(advanced_card)
        .child(info_card)
}

fn kv_row(p: &Palette, key: &str, label: &str, value: &str) -> El {
    row()
        .key(key)
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(
            text(label.to_string())
                .key("label")
                .font(theme::small())
                .color(p.text_secondary)
                .w(150.0)
                .shrink(),
        )
        .child(
            text(value.to_string())
                .key("value")
                .font(theme::mono())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap()
                .selectable(true),
        )
}

fn sticky_bar(s: &State, p: &Palette) -> El {
    let saving = s.settings.saving;
    let mut status = row()
        .key("settings-sticky-status")
        .grow(1.0)
        .shrink()
        .gap(SPACE_2)
        .center_y()
        .child(el().size(8.0, 8.0).radius(4.0).fill(p.warn).a11y_hidden())
        .child(
            text(s.t("settingsUnsaved"))
                .key("settings-sticky-label")
                .font(theme::label())
                .color(p.text),
        );
    if !s.settings.notice.is_empty() {
        status = status.child(line(
            "settings-sticky-notice",
            s.settings.notice.clone(),
            "status",
            p.success,
        ));
    }
    let discard = ui::button(
        p,
        "settings-discard",
        &s.t("settingsDiscard"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !saving,
        |s: &mut State, _tx: &mut Tx| actions::discard_settings_draft(s),
    );
    let save_label = s.t("save");
    let save = if saving {
        let spinner = ui::spinner(p, 14.0).key("spinner");
        let label = text(s.t("busy"))
            .key("label")
            .font(theme::label())
            .color(p.text_inverse)
            .a11y_hidden();
        ui::button_children(
            p,
            "settings-save",
            &save_label,
            vec![spinner, label],
            ButtonVariant::Primary,
            ButtonSize::Sm,
            false,
            |s: &mut State, _tx: &mut Tx| actions::save_settings(s),
        )
    } else {
        ui::button(
            p,
            "settings-save",
            &save_label,
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::save_settings(s),
        )
    };
    row()
        .key("settings-sticky-bar")
        .role("region")
        .label(s.t("settingsUnsaved"))
        .w_full()
        .gap(SPACE_3)
        .center_y()
        .padding(SPACE_3)
        .radius(RADIUS_LG)
        .fill(p.elevated)
        .border(1.0, p.border_strong)
        .shadow(4.0, 12.0, p.shadow_strong)
        .sticky_bottom(12.0)
        .child(status)
        .child(
            row()
                .key("settings-sticky-actions")
                .gap(SPACE_2)
                .shrink()
                .child(discard)
                .child(save),
        )
}
