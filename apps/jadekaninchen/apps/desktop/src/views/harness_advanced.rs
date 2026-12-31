//! Collapsible advanced CLI, environment, and timeout parameters for the Harness workbench.

use crate::actions;
use crate::logic::harness::{HarnessField, HarnessFieldError};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui;
use rune::{col, row, text, Cursor, El, Tx, TxHandler};

fn error_for(s: &State, errors: &[HarnessFieldError], field: HarnessField) -> Option<String> {
    if !s.harness_form.show_errors {
        return None;
    }
    errors
        .iter()
        .find(|entry| entry.field == field)
        .map(|entry| s.t(entry.message_key))
}

pub(super) fn advanced_section(s: &State, p: &Palette, errors: &[HarnessFieldError]) -> El {
    let form = &s.harness_form;
    let open = form.advanced_open;
    let title = s.t("presetAdvanced");
    let hint = s.t("presetAdvancedHint");
    let label = format!("{title} · {hint}");
    let toggle = row()
        .key("harness-advanced-toggle")
        .role("button")
        .label(&label)
        .expanded(open)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h_fit()
        .padding(SPACE_3)
        .gap(SPACE_2)
        .center_y()
        .radius(RADIUS_MD)
        .fill(p.subtle)
        .border(1.0, p.border)
        .focus_ring(2.0, 2.0, p.focus)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .on_press(TxHandler::new(|s: &mut State, _: &mut Tx| {
            s.harness_form.advanced_open = !s.harness_form.advanced_open;
        }))
        .child(
            ui::icon_colored(
                if open { "chevron-up" } else { "chevron-down" },
                16.0,
                p.text_secondary,
            )
            .key("chevron"),
        )
        .child(
            col()
                .key("text")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(2.0)
                .child(
                    text(&title)
                        .key("title")
                        .font(theme::label())
                        .color(p.text)
                        .a11y_hidden(),
                )
                .child(
                    text(&hint)
                        .key("hint")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap()
                        .a11y_hidden(),
                ),
        );

    let mut container = col()
        .key("harness-advanced-section")
        .w_full()
        .gap(SPACE_3)
        .child(toggle);
    if !open {
        return container;
    }

    let meta = actions::brand_meta_for(s, &form.brand);
    let default_cmd = meta
        .map(|m| m.default_command.as_str())
        .filter(|c| !c.is_empty())
        .unwrap_or("my-cli");
    let default_args = meta
        .map(|m| m.default_args.join(" "))
        .filter(|a| !a.is_empty())
        .unwrap_or_default();
    let cmd_label = if form.builtin {
        s.t("harnessCommandOverride")
    } else {
        s.t("presetCommand")
    };
    let cmd_placeholder = if form.builtin {
        s.tf("harnessCommandOverridePh", &[("cmd", default_cmd)])
    } else {
        s.t("presetCommandPlaceholder")
    };
    let args_label = if form.builtin {
        s.t("harnessArgsOverride")
    } else {
        s.t("presetArgs")
    };
    let args_placeholder = if !default_args.is_empty() {
        default_args
    } else {
        s.t("presetArgsPlaceholder")
    };

    let warning = row()
        .key("harness-pass-env-warning")
        .w_full()
        .gap(SPACE_2)
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.warn_soft)
        .border(1.0, p.warn_border)
        .child(ui::icon_colored("alert", 16.0, p.warn).key("icon"))
        .child(
            text(s.t("presetPassEnvWarning"))
                .key("text")
                .font(theme::small())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap(),
        );

    let extra_env_label = s.t("presetExtraEnv");
    let extra_env = ui::textarea_control(
        p,
        "harness-extra-env",
        &form.extra_env,
        |s: &mut State| &mut s.harness_form.extra_env,
        &extra_env_label,
        "OLLAMA_HOST=http://127.0.0.1:11434",
        84.0,
        true,
        (),
    );

    let cmd_field = ui::field(
        p,
        &cmd_label,
        None,
        error_for(s, errors, HarnessField::Command).as_deref(),
        ui::text_input_control(
            p,
            "harness-command-override",
            &form.command_override,
            |s: &mut State| &mut s.harness_form.command_override,
            &cmd_placeholder,
            false,
            (),
        ),
    )
    .key("harness-command-field");

    let args_field = ui::field(
        p,
        &args_label,
        Some(&s.t("presetArgsHint")),
        None,
        ui::text_input_control(
            p,
            "harness-args-override",
            &form.args_override,
            |s: &mut State| &mut s.harness_form.args_override,
            &args_placeholder,
            false,
            (),
        ),
    )
    .key("harness-args-field");

    let cwd_field = ui::field(
        p,
        &s.t("presetCwd"),
        Some(&s.t("presetCwdHint")),
        None,
        ui::text_input_control(
            p,
            "harness-cwd",
            &form.cwd,
            |s: &mut State| &mut s.harness_form.cwd,
            &s.t("presetCwdPlaceholder"),
            false,
            (),
        ),
    )
    .key("harness-cwd-field");

    let pass_env_field = ui::field(
        p,
        &s.t("presetPassEnv"),
        Some(&s.t("presetPassEnvHint")),
        None,
        ui::text_input_control(
            p,
            "harness-pass-env",
            &form.pass_env,
            |s: &mut State| &mut s.harness_form.pass_env,
            "OPENAI_API_KEY, DEEPSEEK_API_KEY",
            false,
            (),
        ),
    )
    .key("harness-pass-env-field");

    let timeout_err = error_for(s, errors, HarnessField::Timeout);
    let timeouts = row()
        .key("harness-timeouts-row")
        .w_full()
        .gap(SPACE_4)
        .child(
            col()
                .key("idle-cell")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .child(ui::field(
                    p,
                    &s.t("presetIdleTimeout"),
                    None,
                    timeout_err.as_deref(),
                    ui::text_input_control(
                        p,
                        "harness-idle-timeout",
                        &form.idle_timeout_ms,
                        |s: &mut State| &mut s.harness_form.idle_timeout_ms,
                        "45000",
                        false,
                        (),
                    ),
                )),
        )
        .child(
            col()
                .key("total-cell")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .child(ui::field(
                    p,
                    &s.t("presetTotalTimeout"),
                    None,
                    timeout_err.as_deref(),
                    ui::text_input_control(
                        p,
                        "harness-total-timeout",
                        &form.total_timeout_ms,
                        |s: &mut State| &mut s.harness_form.total_timeout_ms,
                        "180000",
                        false,
                        (),
                    ),
                )),
        );

    let body = col()
        .key("harness-advanced-body")
        .w_full()
        .gap(SPACE_3)
        .padding(SPACE_4)
        .radius(RADIUS_MD)
        .fill(p.surface)
        .border(1.0, p.border)
        .child(warning)
        .child(cmd_field)
        .child(args_field)
        .child(cwd_field)
        .child(pass_env_field)
        .child(
            ui::field(
                p,
                &s.t("presetExtraEnv"),
                Some(&s.t("presetExtraEnvHint")),
                None,
                extra_env,
            )
            .key("harness-extra-env-field"),
        )
        .child(timeouts)
        .child(ui::switch_setting_row(
            p,
            "harness-allow-in-band",
            &s.t("presetInBandFallback"),
            None,
            form.allow_in_band_fallback,
            true,
            |s: &mut State, _: &mut Tx| {
                s.harness_form.allow_in_band_fallback = !s.harness_form.allow_in_band_fallback;
            },
        ));

    container = container.child(body);
    container
}
