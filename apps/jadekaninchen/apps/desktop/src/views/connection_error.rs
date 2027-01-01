//! Shared localized human-error mapping and harness remediation action strip.

use crate::actions;
use crate::logic::harness as harness_logic;
use crate::model::{HarnessProbeReport, HumanError};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_SM, SPACE_2};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, row, text, El, Tx};

/// Maps a daemon human error onto the localized dictionary while preserving brand,
/// remediation, and raw details.
pub(crate) fn localize_human_error(s: &State, human: &HumanError) -> HumanError {
    let code = human.code.as_deref().unwrap_or(human.category.as_str());
    let brand_name = human
        .brand
        .as_deref()
        .filter(|b| !b.trim().is_empty())
        .map(harness_logic::brand_display_name)
        .unwrap_or("Harness");
    let harness_keys = match code {
        "harness_not_installed" => Some((
            "humanErrorHarnessNotInstalledTitle",
            "humanErrorHarnessNotInstalledSuggestion",
        )),
        "harness_auth_required" => Some((
            "humanErrorHarnessAuthTitle",
            "humanErrorHarnessAuthSuggestion",
        )),
        "harness_outdated" => Some((
            "humanErrorHarnessOutdatedTitle",
            "humanErrorHarnessOutdatedSuggestion",
        )),
        "harness_model_unavailable" => Some((
            "humanErrorHarnessModelTitle",
            "humanErrorHarnessModelSuggestion",
        )),
        "harness_quota_or_rate_limit" => Some((
            "humanErrorHarnessQuotaTitle",
            "humanErrorHarnessQuotaSuggestion",
        )),
        "harness_turn_timeout" => Some((
            "humanErrorHarnessTimeoutTitle",
            "humanErrorHarnessTimeoutSuggestion",
        )),
        "harness_failed" => Some((
            "humanErrorHarnessFailedTitle",
            "humanErrorHarnessFailedSuggestion",
        )),
        _ => None,
    };
    if let Some((title_key, suggestion_key)) = harness_keys {
        let suggestion =
            if !human.suggestion.trim().is_empty() && code == "harness_model_unavailable" {
                human.suggestion.clone()
            } else {
                s.tf(suggestion_key, &[("brand", brand_name)])
            };
        return HumanError {
            category: human.category.clone(),
            code: human.code.clone(),
            brand: human.brand.clone(),
            title: s.tf(title_key, &[("brand", brand_name)]),
            suggestion,
            remediation: human.remediation.clone(),
            raw: human.raw.clone(),
        };
    }

    let keys = match code {
        "rate_limit" => Some(("humanErrorRateLimitTitle", "humanErrorRateLimitSuggestion")),
        "acp_timeout" => Some((
            "humanErrorAcpTimeoutTitle",
            "humanErrorAcpTimeoutSuggestion",
        )),
        "acp_failed" | "acp" => Some(("humanErrorAcpFailedTitle", "humanErrorAcpFailedSuggestion")),
        "auth" => Some(("humanErrorAuthTitle", "humanErrorAuthSuggestion")),
        "connection" => Some((
            "humanErrorConnectionTitle",
            "humanErrorConnectionSuggestion",
        )),
        "unknown" => Some(("humanErrorUnknownTitle", "humanErrorUnknownSuggestion")),
        _ => None,
    };
    match keys {
        Some((title_key, suggestion_key)) => HumanError {
            category: human.category.clone(),
            code: human.code.clone(),
            brand: human.brand.clone(),
            title: s.t(title_key),
            suggestion: s.t(suggestion_key),
            remediation: human.remediation.clone(),
            raw: human.raw.clone(),
        },
        None => human.clone(),
    }
}

/// Builds a localized human error carrying only the probe's remediation commands.
pub(crate) fn probe_remediation_error(s: &State, probe: &HarnessProbeReport) -> Option<HumanError> {
    let remediation = probe.remediation.clone()?;
    let code = match crate::logic::engine_status::probe_availability(probe) {
        "needs_auth" => "harness_auth_required",
        "not_installed" => "harness_not_installed",
        "outdated" => "harness_outdated",
        _ => "harness_failed",
    };
    Some(localize_human_error(
        s,
        &HumanError {
            category: "harness".into(),
            code: Some(code.into()),
            brand: Some(probe.brand.clone()),
            title: String::new(),
            suggestion: String::new(),
            remediation: Some(remediation),
            raw: String::new(),
        },
    ))
}

/// Translates a probe's `auth_status` / `auth_detail` into localized UI copy without
/// leaking raw English CLI paths or sentences.
pub(crate) fn localize_probe_auth(s: &State, probe: &HarnessProbeReport) -> String {
    const KNOWN_ENV_VARS: [&str; 6] = [
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "DEEPSEEK_API_KEY",
        "GEMINI_API_KEY",
        "OPENROUTER_API_KEY",
        "OLLAMA_HOST",
    ];
    match probe.auth_status.as_str() {
        "authenticated" => {
            if let Some(detail) = probe.auth_detail.as_deref() {
                if let Some(var) = KNOWN_ENV_VARS.iter().find(|var| detail.contains(**var)) {
                    return s.tf("harnessAuthDetectedEnv", &[("var", var)]);
                }
            }
            s.t("harnessAuthDetectedLocal")
        }
        "unauthenticated" => s.t("harnessAuthMissing"),
        _ => s.t("harnessAuthUnknown"),
    }
}

/// Shared remediation strip for harness errors: copyable fix command + jump to engine settings.
pub(crate) fn remediation_actions(
    s: &State,
    p: &Palette,
    key_prefix: &str,
    human: &HumanError,
    profile_id: &str,
) -> Option<El> {
    let brand = human.brand.as_deref().unwrap_or("");
    if brand.is_empty() && human.remediation.is_none() {
        return None;
    }
    let meta = actions::brand_meta_for(s, brand);
    let availability = match human.code.as_deref() {
        Some("harness_auth_required") => "needs_auth",
        Some("harness_not_installed") => "not_installed",
        Some("harness_outdated") => "outdated",
        _ => "error",
    };
    let cmd =
        harness_logic::remediation_command(human.remediation.as_ref(), meta, availability, brand);
    let docs_url = harness_logic::remediation_docs_url(human.remediation.as_ref(), meta, brand);
    let target_profile = if !profile_id.trim().is_empty() {
        profile_id.to_string()
    } else {
        brand.to_string()
    };
    let mut wrap = col()
        .key(format!("{key_prefix}-remediation"))
        .w_full()
        .gap(6.0);
    if let Some(command) = cmd {
        wrap = wrap.child(
            row()
                .key("cmd-row")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .child(
                    row()
                        .key("cmd-box")
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .h(28.0)
                        .px(SPACE_2)
                        .center_y()
                        .radius(RADIUS_SM)
                        .fill(p.code_bg)
                        .child(
                            text(&command)
                                .key("cmd")
                                .font(theme::mono_small())
                                .color(p.code_text)
                                .truncate(),
                        ),
                )
                .child(ui::copy_button(
                    p,
                    &format!("{key_prefix}-copy-cmd"),
                    &command,
                    &s.t("copy"),
                    &s.t("copied"),
                )),
        );
    }
    if !target_profile.is_empty() || docs_url.is_some() {
        let mut jump_row = row().key("jump-row").w_full().gap(SPACE_2).flex_wrap();
        if !target_profile.is_empty() {
            jump_row = jump_row.child(ui::button(
                p,
                &format!("{key_prefix}-open-harness"),
                &s.t("harnessOpenSettings"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                move |s: &mut State, _tx: &mut Tx| {
                    s.connection_open = false;
                    actions::open_harness_workbench(s, &target_profile);
                },
            ));
        }
        if let Some(url) = docs_url {
            let url_owned = url.to_string();
            jump_row = jump_row.child(ui::button(
                p,
                &format!("{key_prefix}-open-docs"),
                &s.t("harnessOpenDocs"),
                ButtonVariant::Ghost,
                ButtonSize::Sm,
                true,
                move |s: &mut State, tx: &mut Tx| {
                    actions::open_external_url(s, tx, &url_owned);
                },
            ));
        }
        wrap = wrap.child(jump_row);
    }
    Some(wrap)
}
