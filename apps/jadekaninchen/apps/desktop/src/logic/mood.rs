//! Mood bounds, levels, optimistic snapshots and rollback wrapper.

use crate::format::format_iso_utc;
use crate::model::{MoodHistoryEntry, MoodResponse, MoodSnapshot};

pub const MOOD_BASELINE: i32 = 60;
pub const MOOD_MIN: i32 = 5;
pub const MOOD_MAX: i32 = 100;
pub const MOOD_HISTORY_LIMIT: usize = 20;

pub fn clamp_mood(value: f64) -> i32 {
    if !value.is_finite() {
        return MOOD_BASELINE;
    }
    let rounded = value.round() as i32;
    rounded.clamp(MOOD_MIN, MOOD_MAX)
}

pub fn mood_level_of(value: f64) -> &'static str {
    let clamped = clamp_mood(value);
    if clamped >= 85 {
        "bright"
    } else if clamped >= 70 {
        "good"
    } else if clamped >= 50 {
        "normal"
    } else if clamped >= 35 {
        "low"
    } else {
        "sad"
    }
}

pub fn default_mood_response(now_ms: i64) -> MoodResponse {
    MoodResponse {
        mood: MoodSnapshot {
            value: MOOD_BASELINE,
            level: "normal".into(),
            tone_tag: None,
            reason: None,
            updated_at: format_iso_utc(now_ms),
        },
        history: Vec::new(),
    }
}

pub fn build_optimistic_mood<R: AsRef<str>, N: Into<f64>>(
    previous: Option<&MoodResponse>,
    next_value: N,
    reason: Option<R>,
    now_ms: i64,
) -> MoodResponse {
    let base = previous
        .cloned()
        .unwrap_or_else(|| default_mood_response(now_ms));
    let value = clamp_mood(next_value.into());
    let reason_owned = reason.map(|value| value.as_ref().to_string());
    let entry = MoodHistoryEntry {
        at: now_ms as f64,
        delta: value - base.mood.value,
        value,
        reason: reason_owned.clone(),
        source: "manual".into(),
    };
    let mut history = base.history;
    history.push(entry);
    if history.len() > MOOD_HISTORY_LIMIT {
        let overflow = history.len() - MOOD_HISTORY_LIMIT;
        history.drain(0..overflow);
    }
    MoodResponse {
        mood: MoodSnapshot {
            value,
            level: mood_level_of(value as f64).into(),
            tone_tag: None,
            reason: reason_owned,
            updated_at: format_iso_utc(now_ms),
        },
        history,
    }
}

pub fn run_optimistic_mood_update<F, O, R, E>(
    previous: Option<&MoodResponse>,
    next_value: f64,
    reason: &str,
    now_ms: i64,
    request: F,
    mut on_optimistic: O,
    mut on_rollback: R,
) -> Result<MoodResponse, E>
where
    F: FnOnce(i32, &str) -> Result<(), E>,
    O: FnMut(&MoodResponse),
    R: FnMut(Option<&MoodResponse>),
{
    let optimistic = build_optimistic_mood(previous, next_value, Some(reason), now_ms);
    on_optimistic(&optimistic);
    match request(optimistic.mood.value, reason) {
        Ok(()) => Ok(optimistic),
        Err(error) => {
            on_rollback(previous);
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format::parse_ts_ms;

    fn now() -> i64 {
        parse_ts_ms("2026-12-11T12:00:00.000Z").unwrap()
    }

    fn mood_at(value: i32, history: Vec<MoodHistoryEntry>) -> MoodResponse {
        MoodResponse {
            mood: MoodSnapshot {
                value,
                level: mood_level_of(value as f64).into(),
                tone_tag: None,
                reason: None,
                updated_at: "2026-12-11T10:00:00.000Z".into(),
            },
            history,
        }
    }

    #[test]
    fn clamp_mood_keeps_backend_bounds_and_rounds_finite_values() {
        assert_eq!(clamp_mood(1.0), MOOD_MIN);
        assert_eq!(clamp_mood(1000.0), MOOD_MAX);
        assert_eq!(clamp_mood(72.6), 73);
        assert_eq!(clamp_mood(f64::NAN), MOOD_BASELINE);
        assert_eq!(clamp_mood(f64::INFINITY), MOOD_BASELINE);
    }

    #[test]
    fn mood_levels_match_thresholds() {
        assert_eq!(mood_level_of(100.0), "bright");
        assert_eq!(mood_level_of(85.0), "bright");
        assert_eq!(mood_level_of(84.0), "good");
        assert_eq!(mood_level_of(70.0), "good");
        assert_eq!(mood_level_of(69.0), "normal");
        assert_eq!(mood_level_of(50.0), "normal");
        assert_eq!(mood_level_of(49.0), "low");
        assert_eq!(mood_level_of(35.0), "low");
        assert_eq!(mood_level_of(34.0), "sad");
        assert_eq!(mood_level_of(5.0), "sad");
    }

    #[test]
    fn default_response_uses_baseline_and_iso_time() {
        let now_ms = now();
        let response = default_mood_response(now_ms);
        assert_eq!(response.mood.value, MOOD_BASELINE);
        assert_eq!(response.mood.level, "normal");
        assert_eq!(response.mood.updated_at, "2026-12-11T12:00:00.000Z");
        assert!(response.history.is_empty());
    }

    #[test]
    fn optimistic_snapshot_moves_chip_level_and_history() {
        let now_ms = now();
        let previous = mood_at(60, vec![]);
        let next = build_optimistic_mood(Some(&previous), 72.0, Some("manual adjustment"), now_ms);
        assert_eq!(next.mood.value, 72);
        assert_eq!(next.mood.level, "good");
        assert_eq!(next.mood.reason.as_deref(), Some("manual adjustment"));
        assert_eq!(next.mood.updated_at, "2026-12-11T12:00:00.000Z");
        assert_eq!(next.history.len(), 1);
        assert_eq!(
            next.history[0],
            MoodHistoryEntry {
                at: now_ms as f64,
                delta: 12,
                value: 72,
                reason: Some("manual adjustment".into()),
                source: "manual".into(),
            }
        );
        assert_eq!(previous.mood.value, 60);
        assert!(previous.history.is_empty());

        let from_integer = build_optimistic_mood(
            Some(&previous),
            72,
            Some(String::from("manual adjustment")),
            now_ms,
        );
        assert_eq!(from_integer.mood.value, 72);
    }

    #[test]
    fn optimistic_history_keeps_newest_20_and_starts_from_baseline() {
        let now_ms = now();
        let history: Vec<MoodHistoryEntry> = (0..20)
            .map(|index| MoodHistoryEntry {
                at: (now_ms - (20 - index) * 60_000) as f64,
                delta: 1,
                value: 60,
                reason: None,
                source: "manual".into(),
            })
            .collect();
        let next =
            build_optimistic_mood(Some(&mood_at(60, history)), 61.0, None::<&str>, now_ms);
        assert_eq!(next.history.len(), 20);
        assert_eq!(next.history.last().unwrap().value, 61);

        let from_null = build_optimistic_mood(None, 90.0, None::<&str>, now_ms);
        assert_eq!(from_null.mood.value, 90);
        assert_eq!(from_null.history.len(), 1);
        assert_eq!(from_null.history[0].delta, 30);
    }

    #[test]
    fn failed_mood_request_rolls_back_to_previous_snapshot() {
        let now_ms = now();
        let previous = mood_at(
            68,
            vec![MoodHistoryEntry {
                at: (now_ms - 60_000) as f64,
                delta: 8,
                value: 68,
                reason: Some("warm".into()),
                source: "keyword".into(),
            }],
        );
        let mut seen: Vec<MoodResponse> = Vec::new();
        let mut rolled_back: Option<MoodResponse> = None;
        let result: Result<MoodResponse, &'static str> = run_optimistic_mood_update(
            Some(&previous),
            78.0,
            "manual adjustment",
            now_ms,
            |_value, _reason| Err("network down"),
            |next| seen.push(next.clone()),
            |restored| rolled_back = restored.cloned(),
        );
        assert_eq!(result.unwrap_err(), "network down");
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].mood.value, 78);
        assert_eq!(rolled_back.as_ref(), Some(&previous));
    }

    #[test]
    fn successful_mood_request_keeps_optimistic_snapshot() {
        let now_ms = now();
        let previous = mood_at(60, vec![]);
        let mut seen: Vec<MoodResponse> = Vec::new();
        let mut rollback_called = false;
        let mut sent: Option<(i32, String)> = None;
        let result = run_optimistic_mood_update(
            Some(&previous),
            71.0,
            "coffee",
            now_ms,
            |value, reason| {
                sent = Some((value, reason.to_string()));
                Ok::<(), &'static str>(())
            },
            |next| seen.push(next.clone()),
            |_| rollback_called = true,
        )
        .unwrap();
        assert_eq!(sent, Some((71, "coffee".to_string())));
        assert!(!rollback_called);
        assert_eq!(seen.len(), 1);
        assert_eq!(result, seen[0]);
        assert_eq!(result.mood.value, 71);
    }
}
