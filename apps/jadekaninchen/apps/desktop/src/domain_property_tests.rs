//! Deterministic seeded property tests for domain logic helpers.

use super::test_rng::{check_eq, check_prop, check_true, TestRng, ASCII_ALNUM, TOKEN_CHARS};
use crate::logic::mood::{
    build_optimistic_mood, clamp_mood, mood_level_of, MOOD_HISTORY_LIMIT, MOOD_MAX, MOOD_MIN,
};
use crate::logic::persona::{
    parse_persona_content, parse_persona_tags, serialize_persona_content, PersonaContent,
};
use crate::logic::preset::{
    group_presets, parse_args, parse_env_lines, parse_pass_env, PresetType,
};
use crate::logic::settings::is_valid_timezone;
use crate::logic::shortcuts::{filter_commands, CommandItem};
use crate::logic::{is_http_url, is_https_url};
use crate::model::{MoodHistoryEntry, MoodResponse, MoodSnapshot, PresetItem};
use std::collections::{BTreeMap, HashSet};

fn random_preset(rng: &mut TestRng, idx: usize) -> PresetItem {
    let preset_type = if rng.next_bool() {
        PresetType::Acp.as_str()
    } else {
        PresetType::DirectLlm.as_str()
    };
    PresetItem {
        id: format!("p-{idx}"),
        name: format!("Preset {idx}"),
        r#type: preset_type.to_string(),
        command: "node".into(),
        base_url: "https://example.com".into(),
        ..Default::default()
    }
}

fn random_command(rng: &mut TestRng, idx: usize) -> CommandItem {
    const TERMS: &[&str] = &[
        "settings", "config", "logs", "account", "memory", "mood", "persona", "preset", "sync",
        "dispatch", "refresh", "open", "兔子", "设置", "日志",
    ];
    let kw_len = rng.next_range(4);
    let mut keywords = Vec::with_capacity(kw_len);
    for _ in 0..kw_len {
        keywords.push((*rng.pick(TERMS)).to_string());
    }
    CommandItem {
        id: format!("cmd-{idx}"),
        label: format!("{} {}", rng.pick(TERMS), rng.pick(TERMS)),
        group: rng.next_bool().then(|| (*rng.pick(TERMS)).to_string()),
        keywords,
    }
}

#[test]
fn filter_commands_empty_returns_all_and_queries_are_monotone() {
    const SINGLE_PREFIXES: &[&str] = &["", "s", "c", "l", "a", "m", "p", "兔", "设", "日"];
    const EXTENSIONS: &[&str] = &["", "e", "o", "g", "u", "n", "子", "置", "志"];
    check_prop(
        "filter_commands_monotonicity",
        0xF661_3000_0001,
        400,
        |rng, _| {
            let len = rng.next_usize_inclusive(0, 20);
            let commands: Vec<CommandItem> = (0..len).map(|i| random_command(rng, i)).collect();
            let all_ids: Vec<&str> = commands.iter().map(|c| c.id.as_str()).collect();
            let blank_query = " ".repeat(rng.next_range(4));
            let empty_res = filter_commands(&commands, &blank_query);
            let empty_ids: Vec<&str> = empty_res.iter().map(|c| c.id.as_str()).collect();
            check_eq(empty_ids, all_ids, "blank query preserves all commands")?;

            let q1 = format!("{}{}", rng.pick(SINGLE_PREFIXES), rng.pick(EXTENSIONS));
            let q2 = format!("{q1}{}", rng.pick(EXTENSIONS));
            let q3 = format!("{q2} {}", rng.pick(SINGLE_PREFIXES));
            let id_set = |q: &str| -> HashSet<String> {
                filter_commands(&commands, q)
                    .into_iter()
                    .map(|c| c.id)
                    .collect()
            };
            let (s1, s2, s3) = (id_set(&q1), id_set(&q2), id_set(&q3));
            check_true(s2.is_subset(&s1), || {
                format!("suffix widened results: q1={q1:?} q2={q2:?}")
            })?;
            check_true(s3.is_subset(&s2), || {
                format!("extra term widened results: q2={q2:?} q3={q3:?}")
            })
        },
    );
}

#[test]
fn clamp_mood_is_bounded_idempotent_and_monotone() {
    check_prop("clamp_mood_invariants", 0x1172_4000_0001, 500, |rng, _| {
        let a = match rng.next_range(12) {
            0 => f64::NAN,
            1 => f64::INFINITY,
            2 => f64::NEG_INFINITY,
            3 => -0.0,
            _ => rng.next_i64_inclusive(-200, 300) as f64 / 4.0,
        };
        let ca = clamp_mood(a);
        check_true((MOOD_MIN..=MOOD_MAX).contains(&ca), || {
            format!("clamp_mood({a}) = {ca} out of [{MOOD_MIN}, {MOOD_MAX}]")
        })?;
        check_eq(clamp_mood(ca as f64), ca, "idempotence")?;
        let level = mood_level_of(a);
        check_true(
            matches!(level, "bright" | "good" | "normal" | "low" | "sad"),
            || format!("unexpected level {level:?}"),
        )?;
        check_eq(level, mood_level_of(ca as f64), "level agrees with clamped")?;
        let b = rng.next_i64_inclusive(-200, 300) as f64 / 4.0;
        if a.is_finite() && a <= b {
            check_true(ca <= clamp_mood(b), || {
                format!("monotonicity violated: {a} <= {b}")
            })?;
        }
        Ok(())
    });
}

#[test]
fn build_optimistic_mood_enforces_history_cap_bounds_and_delta() {
    check_prop(
        "build_optimistic_mood_invariants",
        0x1172_4000_0002,
        300,
        |rng, _| {
            let prev_len = rng.next_usize_inclusive(0, MOOD_HISTORY_LIMIT + 10);
            let prev_val = clamp_mood(rng.next_i64_inclusive(-50, 150) as f64);
            let history: Vec<MoodHistoryEntry> = (0..prev_len)
                .map(|i| MoodHistoryEntry {
                    at: i as f64 * 1000.0,
                    delta: 0,
                    value: prev_val,
                    reason: None,
                    source: "manual".into(),
                })
                .collect();
            let previous = rng.next_bool().then(|| MoodResponse {
                mood: MoodSnapshot {
                    value: prev_val,
                    level: mood_level_of(prev_val as f64).into(),
                    tone_tag: None,
                    reason: None,
                    updated_at: "2026-12-11T10:00:00.000Z".into(),
                },
                history,
            });
            let target = rng.next_i64_inclusive(-100, 200) as f64;
            let expected_prev = previous.as_ref().map_or(60, |p| p.mood.value);
            let next =
                build_optimistic_mood(previous.as_ref(), target, Some("test"), 1_796_990_400_000);
            check_true((MOOD_MIN..=MOOD_MAX).contains(&next.mood.value), || {
                format!("mood value out of range: {}", next.mood.value)
            })?;
            check_true(
                !next.history.is_empty() && next.history.len() <= MOOD_HISTORY_LIMIT,
                || format!("history len out of bounds: {}", next.history.len()),
            )?;
            let last = next.history.last().ok_or("missing history entry")?;
            check_eq(last.value, next.mood.value, "last history value")?;
            check_eq(last.delta, next.mood.value - expected_prev, "delta matches")?;
            check_eq(
                next.mood.level.as_str(),
                mood_level_of(next.mood.value as f64),
                "level matches value",
            )
        },
    );
}

#[test]
fn persona_serialize_then_parse_round_trips_valid_content() {
    check_prop("persona_round_trip", 0x2283_5000_0001, 400, |rng, _| {
        let tags: Vec<String> = (0..rng.next_usize_inclusive(0, 6))
            .map(|_| rng.string_from(ASCII_ALNUM, 1, 10))
            .collect();
        let extra_lines: Vec<String> = (0..rng.next_usize_inclusive(0, 3))
            .map(|i| format!("meta_{i}: {}", rng.string_from(ASCII_ALNUM, 1, 10)))
            .collect();
        let body = (0..rng.next_usize_inclusive(1, 4))
            .map(|_| rng.string_from(ASCII_ALNUM, 1, 16))
            .collect::<Vec<_>>()
            .join("\n");
        let content = PersonaContent {
            name: rng.string_from(ASCII_ALNUM, 0, 16),
            description: rng.string_from(ASCII_ALNUM, 0, 24),
            tags,
            body,
            extra_lines,
        };
        let serialized = serialize_persona_content(&content);
        check_eq(parse_persona_content(&serialized), content, "round-trip")
    });
}

#[test]
fn persona_round_trip_is_idempotent_on_arbitrary_frontmatter() {
    check_prop("persona_idempotence", 0x2283_5000_0002, 300, |rng, _| {
        let tags: Vec<String> = (0..rng.next_range(5))
            .map(|_| rng.mixed_utf8(0, 8))
            .collect();
        let content = PersonaContent {
            name: rng.mixed_utf8(0, 16),
            description: rng.mixed_utf8(0, 20),
            tags,
            body: rng.mixed_utf8(0, 40),
            extra_lines: vec!["author: jade".into()],
        };
        let parsed_once = parse_persona_content(&serialize_persona_content(&content));
        let parsed_twice = parse_persona_content(&serialize_persona_content(&parsed_once));
        check_eq(parsed_twice, parsed_once, "idempotent parse")
    });
}

#[test]
fn parse_persona_tags_round_trips_clean_tags_and_drops_blanks() {
    check_prop(
        "parse_persona_tags_invariants",
        0x2283_5000_0003,
        400,
        |rng, _| {
            let tags: Vec<String> = (0..rng.next_usize_inclusive(0, 8))
                .map(|_| rng.string_from(ASCII_ALNUM, 1, 10))
                .collect();
            let sep = *rng.pick(&[",", ", ", "，"]);
            let wrapped = if rng.next_bool() {
                format!("[{}]", tags.join(sep))
            } else {
                tags.join(sep)
            };
            check_eq(parse_persona_tags(&wrapped), tags, "clean tag round-trip")?;
            let noisy = rng.string_from(&['a', 'b', ',', '，', ' ', '[', ']'], 0, 24);
            let noisy_parsed = parse_persona_tags(&noisy);
            check_true(noisy_parsed.iter().all(|t| !t.trim().is_empty()), || {
                format!("empty tag emitted from {noisy:?}: {noisy_parsed:?}")
            })
        },
    );
}

#[test]
fn preset_parse_env_lines_round_trips_and_ignores_comments() {
    check_prop("preset_parse_env_lines", 0x3394_6000_0001, 400, |rng, _| {
        let count = rng.next_usize_inclusive(0, 8);
        let mut expected = BTreeMap::new();
        let mut lines = Vec::new();
        for i in 0..count {
            if rng.next_range(4) == 0 {
                lines.push(format!("# comment {i}"));
                lines.push("   ".into());
            }
            let key = format!("ENV_{i}_{}", rng.string_from(ASCII_ALNUM, 1, 6));
            let val = rng.string_from(TOKEN_CHARS, 0, 12);
            lines.push(format!("  {key} = {val}  "));
            expected.insert(key, val);
        }
        lines.push("NO_EQUALS_HERE".into());
        lines.push("=missing_key".into());
        check_eq(
            parse_env_lines(&lines.join("\n")),
            expected,
            "env map round-trip",
        )
    });
}

#[test]
fn preset_parse_pass_env_deduplicates_in_first_seen_order() {
    check_prop("preset_parse_pass_env", 0x3394_6000_0002, 400, |rng, _| {
        const VARS: &[&str] = &["PATH", "HOME", "API_KEY", "LANG", "NODE_ENV", "TERM"];
        let mut raw = String::new();
        let mut expected = Vec::new();
        for _ in 0..rng.next_usize_inclusive(0, 12) {
            let var = *rng.pick(VARS);
            if !expected.iter().any(|existing: &String| existing == var) {
                expected.push(var.to_string());
            }
            raw.push_str(var);
            raw.push_str(rng.pick(&[",", ", ", "，", " ", "\n\t"]));
        }
        let parsed = parse_pass_env(&raw);
        check_eq(&parsed, &expected, "dedup first-seen order")?;
        let unique: HashSet<&String> = parsed.iter().collect();
        check_eq(unique.len(), parsed.len(), "no duplicates")
    });
}

#[test]
fn preset_parse_args_and_group_presets_preserve_invariants() {
    check_prop(
        "preset_parse_args_and_grouping",
        0x3394_6000_0003,
        300,
        |rng, _| {
            let args: Vec<String> = (0..rng.next_usize_inclusive(0, 8))
                .map(|_| rng.string_from(TOKEN_CHARS, 1, 10))
                .collect();
            let joined = args.join(*rng.pick(&[" ", "  ", "\t", "\n"]));
            check_eq(parse_args(&joined), args, "args round-trip")?;

            let presets: Vec<PresetItem> = (0..rng.next_usize_inclusive(0, 20))
                .map(|i| random_preset(rng, i))
                .collect();
            let groups = group_presets(&presets);
            check_eq(
                groups.acp.len() + groups.direct_llm.len(),
                presets.len(),
                "partition sum",
            )?;
            let expected_acp: Vec<&str> = presets
                .iter()
                .filter(|p| p.is_acp())
                .map(|p| p.id.as_str())
                .collect();
            let actual_acp: Vec<&str> = groups.acp.iter().map(|p| p.id.as_str()).collect();
            check_eq(actual_acp, expected_acp, "acp order")?;
            let expected_llm: Vec<&str> = presets
                .iter()
                .filter(|p| !p.is_acp())
                .map(|p| p.id.as_str())
                .collect();
            let actual_llm: Vec<&str> = groups.direct_llm.iter().map(|p| p.id.as_str()).collect();
            check_eq(actual_llm, expected_llm, "direct-llm order")
        },
    );
}

#[test]
fn url_and_timezone_guards_hold_implication_and_trim_invariants() {
    const URL_PARTS: &[&str] = &[
        "https://",
        "http://",
        "HTTPS://",
        "ftp://",
        "example.com",
        "127.0.0.1:8080",
        "[::1]:9000",
        "/path",
        " ",
        "\t",
        "bad host",
        ":99999",
        "",
    ];
    const TZ_REGIONS: &[&str] = &["Asia/", "Europe/", "America/", "Etc/", "Mars/", ""];
    const TZ_NAMES: &[&str] = &["Shanghai", "UTC", "Berlin", "GMT+8", "bad name", "", "A/B"];
    check_prop(
        "url_and_timezone_guards",
        0x44A5_7000_0001,
        400,
        |rng, _| {
            let url = format!(
                "{}{}{}{}",
                rng.pick(URL_PARTS),
                rng.pick(URL_PARTS),
                rng.pick(URL_PARTS),
                rng.pick(URL_PARTS)
            );
            if is_https_url(&url) {
                check_true(is_http_url(&url), || {
                    format!("https without http for {url:?}")
                })?;
            }
            let tz = format!("{}{}", rng.pick(TZ_REGIONS), rng.pick(TZ_NAMES));
            let padded = format!("  {tz}\t");
            check_eq(
                is_valid_timezone(&tz),
                is_valid_timezone(&padded),
                &format!("trim invariance for {tz:?}"),
            )
        },
    );
}
