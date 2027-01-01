//! Unified engine readiness derivation shared by the wizard, overview, top bar,
//! connection drawer, and activation checklist.

use crate::logic::harness::availability_label_key;
use crate::model::{AccountItem, HarnessProbeReport, HumanError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineReadiness {
    Verified,
    Unverified,
    NotReady,
    Failed,
}

#[derive(Clone, Debug, PartialEq)]
pub struct EngineStatus {
    pub readiness: EngineReadiness,
    pub probe_status: String,
    pub error: Option<HumanError>,
    pub observed_reply: bool,
}

pub fn is_connected(sync_state: &str) -> bool {
    matches!(sync_state, "READY" | "SYNCING" | "LIVE")
}

/// A probe only counts as verified when the daemon persisted a passed handshake
/// for the current profile fingerprint; older daemons that reported static
/// `ready` without `verification` degrade to unverified.
pub fn harness_probe_verified(probe: Option<&HarnessProbeReport>) -> bool {
    probe.is_some_and(|report| {
        report.availability == "ready"
            && report
                .verification
                .as_ref()
                .is_some_and(|verification| verification.status == "passed")
    })
}

pub fn probe_availability(probe: &HarnessProbeReport) -> &str {
    if probe.availability == "ready" && !harness_probe_verified(Some(probe)) {
        "unverified"
    } else {
        &probe.availability
    }
}

fn runtime_turn_error(account: &AccountItem) -> Option<HumanError> {
    let text = account.runtime.last_error.as_deref()?.trim();
    if text.is_empty() {
        return None;
    }
    Some(HumanError {
        category: "harness".into(),
        code: Some("harness_failed".into()),
        brand: account
            .runtime
            .harness_brand
            .clone()
            .or_else(|| account.harness_brand.clone()),
        title: text.lines().next().unwrap_or(text).to_string(),
        suggestion: String::new(),
        remediation: None,
        raw: text.to_string(),
    })
}

fn probe_failure_error(probe: &HarnessProbeReport) -> Option<HumanError> {
    if let Some(error) = probe
        .verification
        .as_ref()
        .and_then(|verification| verification.error.clone())
    {
        return Some(error);
    }
    if probe.availability != "failed" {
        return None;
    }
    Some(HumanError {
        category: "harness".into(),
        code: Some("harness_failed".into()),
        brand: Some(probe.brand.clone()),
        title: String::new(),
        suggestion: String::new(),
        remediation: probe.remediation.clone(),
        raw: String::new(),
    })
}

pub fn derive_engine_status(
    account: &AccountItem,
    probe: Option<&HarnessProbeReport>,
    fallback_error: Option<&HumanError>,
) -> EngineStatus {
    let runtime = &account.runtime;
    let connected = is_connected(&runtime.sync_state);
    let stats = runtime.stats.as_ref();
    let outbound_sent = stats.map(|s| s.outbound_sent).unwrap_or(0);
    let turns_failed = stats.map(|s| s.turns_failed).unwrap_or(0);
    let observed_reply = runtime.first_reply_at.is_some() || outbound_sent > 0;
    let probe_status = probe
        .map(|p| probe_availability(p).to_string())
        .unwrap_or_else(|| "unknown".to_string());

    if let Some(human) = runtime
        .human_error
        .as_ref()
        .filter(|human| human.category == "harness" || human.brand.is_some())
    {
        return EngineStatus {
            readiness: EngineReadiness::Failed,
            probe_status,
            error: Some(human.clone()),
            observed_reply,
        };
    }
    if !connected {
        if let Some(human) =
            fallback_error.filter(|human| human.category == "harness" || human.brand.is_some())
        {
            return EngineStatus {
                readiness: EngineReadiness::Failed,
                probe_status,
                error: Some(human.clone()),
                observed_reply,
            };
        }
    }
    if runtime.last_error_source.as_deref() == Some("turn")
        && turns_failed > 0
        && outbound_sent == 0
        && !observed_reply
    {
        if let Some(error) = runtime
            .human_error
            .clone()
            .or_else(|| runtime_turn_error(account))
        {
            return EngineStatus {
                readiness: EngineReadiness::Failed,
                probe_status,
                error: Some(error),
                observed_reply,
            };
        }
    }
    if let Some(report) = probe {
        let failed = report.availability == "failed"
            || report
                .verification
                .as_ref()
                .is_some_and(|verification| verification.status == "failed");
        if failed {
            return EngineStatus {
                readiness: EngineReadiness::Failed,
                probe_status,
                error: probe_failure_error(report),
                observed_reply,
            };
        }
    }
    if harness_probe_verified(probe) {
        return EngineStatus {
            readiness: EngineReadiness::Verified,
            probe_status,
            error: None,
            observed_reply,
        };
    }
    if observed_reply {
        return EngineStatus {
            readiness: EngineReadiness::Verified,
            probe_status,
            error: None,
            observed_reply,
        };
    }
    match probe_status.as_str() {
        "needs_auth" | "not_installed" | "outdated" | "error" => EngineStatus {
            readiness: EngineReadiness::NotReady,
            probe_status,
            error: None,
            observed_reply,
        },
        _ => EngineStatus {
            readiness: EngineReadiness::Unverified,
            probe_status,
            error: None,
            observed_reply,
        },
    }
}

pub fn readiness_label_key(status: &EngineStatus) -> &'static str {
    match status.readiness {
        EngineReadiness::Verified => "harnessStatusReady",
        EngineReadiness::Unverified => "harnessStatusUnverified",
        EngineReadiness::Failed => "harnessStatusFailed",
        EngineReadiness::NotReady => availability_label_key(&status.probe_status),
    }
}
