//! Deterministic seeded property tests for log, format and shell helpers.

use super::test_rng::{check_eq, check_prop, check_true, TestRng, ASCII_ALNUM};
use crate::format::{
    format_currency_usd, format_decimal, format_iso_utc, format_list, format_number,
    format_relative_time, parse_ts_ms,
};
use crate::i18n::Locale;
use crate::logic::log_filter::{
    assign_log_keys, count_log_levels, filter_keyed_logs, page_log_entries, redact_secrets,
    LogFilter, LogLevelFilter,
};
use crate::model::LogEntry;
use crate::shell::control::encode_uri_component;
use crate::shell::updater::compare_semver;
use std::collections::HashSet;

fn random_log_entry(rng: &mut TestRng, idx: usize) -> LogEntry {
    const LEVELS: &[&str] = &["error", "warn", "info", "debug", "trace"];
    const SCOPES: &[&str] = &["transport", "account-manager", "memory", "daemon"];
    const WORDS: &[&str] = &[
        "dispatch", "socket", "retry", "timeout", "ready", "closed", "ok", "boom", "sync", "auth",
    ];
    let ts_ms = rng.next_i64_inclusive(1_700_000_000_000, 1_800_000_000_000);
    let level = (*rng.pick(LEVELS)).to_string();
    let scope = (*rng.pick(SCOPES)).to_string();
    let account_id = if rng.next_bool() {
        Some(format!("acc-{}", rng.next_range(5)))
    } else {
        None
    };
    let word_count = rng.next_usize_inclusive(1, 4);
    let mut parts = Vec::with_capacity(word_count);
    for _ in 0..word_count {
        parts.push(*rng.pick(WORDS));
    }
    LogEntry {
        ts: format_iso_utc(ts_ms),
        level,
        account_id,
        scope,
        message: format!("{} #{idx}", parts.join(" ")),
    }
}

fn decode_uri_component(encoded: &str) -> Result<String, String> {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(format!("truncated escape at {i}: {encoded:?}"));
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|e| format!("non-utf8 escape: {e}"))?;
            let value =
                u8::from_str_radix(hex, 16).map_err(|e| format!("invalid hex {hex:?}: {e}"))?;
            out.push(value);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| format!("decoded bytes are not utf-8: {e}"))
}

fn random_semver_core(rng: &mut TestRng) -> String {
    let major = rng.next_range(20);
    let minor = rng.next_range(20);
    let patch = rng.next_range(20);
    let prefix = *rng.pick(&["", "v", "V", "  "]);
    let suffix = *rng.pick(&["", "-alpha.1", "-rc.2", "+build.9", "-beta+meta"]);
    format!("{prefix}{major}.{minor}.{patch}{suffix}")
}

fn is_valid_iso_utc(text: &str) -> bool {
    let b = text.as_bytes();
    if b.len() != 24 {
        return false;
    }
    let digit_positions = [0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18, 20, 21, 22];
    b[4] == b'-'
        && b[7] == b'-'
        && b[10] == b'T'
        && b[13] == b':'
        && b[16] == b':'
        && b[19] == b'.'
        && b[23] == b'Z'
        && digit_positions.iter().all(|&i| b[i].is_ascii_digit())
}

#[test]
fn redact_secrets_masks_generated_bearer_sk_jwt_and_kv() {
    const CRED_KEYS: &[&str] = &[
        "account_key",
        "llmApiKey",
        "llm_api_key",
        "api_key",
        "api-key",
        "access_token",
        "refresh_token",
        "token",
        "secret",
        "passwd",
        "password",
        "authorization",
        "x-jk-token",
    ];
    check_prop(
        "redact_secrets_masks_generated_secrets",
        0xA11C_E000_0001,
        400,
        |rng, _| {
            let raw_secret = format!("zQ{}", rng.ascii_token(12, 24));
            let (input, leaked_probe) = match rng.next_range(4) {
                0 => {
                    let prefix = *rng.pick(&["Bearer ", "bearer\t", "Authorization: Bearer "]);
                    (format!("hdr {prefix}{raw_secret} tail"), raw_secret.clone())
                }
                1 => {
                    let sk = format!("sk-{raw_secret}");
                    (format!("key={sk} end"), sk)
                }
                2 => {
                    let h = rng.ascii_token(4, 12);
                    let p = rng.ascii_token(6, 16);
                    let jwt = format!("eyJ{h}.{p}.{raw_secret}");
                    (format!("jwt {jwt} done"), raw_secret.clone())
                }
                _ => {
                    let key = *rng.pick(CRED_KEYS);
                    let sep = *rng.pick(&["=", ": ", " = ", ":"]);
                    let quote = *rng.pick(&["", "\"", "'"]);
                    (
                        format!("ctx {key}{sep}{quote}{raw_secret}{quote}; next"),
                        raw_secret.clone(),
                    )
                }
            };
            let redacted = redact_secrets(&input);
            check_true(!redacted.contains(&leaked_probe), || {
                format!("leaked {leaked_probe:?} in {redacted:?} from {input:?}")
            })?;
            check_eq(redact_secrets(&redacted), redacted, "idempotence")
        },
    );
}

#[test]
fn redact_secrets_is_idempotent_on_mixed_inputs() {
    const FRAGMENTS: &[&str] = &[
        "Bearer ",
        "bearer ",
        "sk-",
        "eyJabc.def.ghi",
        "token=",
        "password: ",
        "llmApiKey=\"",
        "x-jk-token: ",
        "api-key=",
        "\" ",
        "' ",
        "; ",
        ", ",
        "ok ",
        "中文 ",
        "***",
        "\n",
    ];
    check_prop(
        "redact_secrets_mixed_idempotence",
        0xA11C_E000_0002,
        400,
        |rng, _| {
            let count = rng.next_usize_inclusive(0, 8);
            let mut text = String::new();
            for _ in 0..count {
                if rng.next_bool() {
                    text.push_str(rng.pick(FRAGMENTS));
                } else {
                    text.push_str(&rng.ascii_token(1, 14));
                }
            }
            let once = redact_secrets(&text);
            let twice = redact_secrets(&once);
            check_eq(twice, once, &format!("input={text:?}"))
        },
    );
}

#[test]
fn page_log_entries_preserves_partition_suffix_and_edge_limits() {
    check_prop(
        "page_log_entries_invariants",
        0xB22D_F000_0001,
        500,
        |rng, _| {
            let len = rng.next_usize_inclusive(0, 120);
            let entries: Vec<usize> = (0..len).collect();
            let limit = match rng.next_range(5) {
                0 => 0,
                1 => 1,
                2 => len.saturating_add(5),
                _ => rng.next_usize_inclusive(0, len + 20),
            };
            let page = page_log_entries(&entries, limit);
            check_eq(page.shown.len() + page.hidden, len, "partition sum")?;
            check_eq(
                page.shown.as_slice(),
                &entries[page.hidden..],
                "newest suffix",
            )?;
            check_eq(page.shown.len(), len.min(limit.max(1)), "clamped length")?;
            if limit == 0 || limit == 1 {
                check_eq(page.shown.len(), len.min(1), "zero/one limit edge")?;
            }
            if limit >= len {
                check_eq(page.hidden, 0, "large limit hides nothing")?;
            }
            Ok(())
        },
    );
}

#[test]
fn assign_log_keys_and_count_levels_hold_structural_invariants() {
    check_prop(
        "assign_log_keys_and_count_levels",
        0xB22D_F000_0002,
        300,
        |rng, _| {
            let len = rng.next_usize_inclusive(0, 30);
            let mut entries: Vec<LogEntry> = Vec::with_capacity(len);
            for i in 0..len {
                if i > 0 && rng.next_range(4) == 0 {
                    entries.push(entries[i - 1].clone());
                } else {
                    entries.push(random_log_entry(rng, i));
                }
            }
            let keyed = assign_log_keys(&entries);
            let keyed_again = assign_log_keys(&entries);
            check_eq(keyed.len(), len, "keyed len")?;
            check_eq(&keyed, &keyed_again, "deterministic keys")?;
            let unique_keys: HashSet<&str> = keyed.iter().map(|item| item.key.as_str()).collect();
            check_eq(unique_keys.len(), len, "unique keys")?;
            for (row, src) in keyed.iter().zip(entries.iter()) {
                check_eq(&row.entry, src, "preserved payload")?;
            }
            let counts = count_log_levels(&entries);
            check_eq(counts.all, len, "counts.all")?;
            let known_sum = counts.error + counts.warn + counts.info + counts.debug;
            let expected_known = entries
                .iter()
                .filter(|e| matches!(e.level.as_str(), "error" | "warn" | "info" | "debug"))
                .count();
            check_eq(known_sum, expected_known, "known level sum")?;
            check_true(known_sum <= counts.all, || "known sum exceeds total".into())
        },
    );
}

#[test]
fn filter_keyed_logs_is_monotone_in_level_and_keyword() {
    const SPECIFIC_LEVELS: &[LogLevelFilter] = &[
        LogLevelFilter::Error,
        LogLevelFilter::Warn,
        LogLevelFilter::Info,
        LogLevelFilter::Debug,
    ];
    const QUERY_PARTS: &[&str] = &["", "d", "di", "dis", "acc", "err", "o", "1"];
    check_prop(
        "filter_keyed_logs_monotonicity",
        0xB22D_F000_0003,
        300,
        |rng, _| {
            let len = rng.next_usize_inclusive(0, 25);
            let entries: Vec<LogEntry> = (0..len).map(|i| random_log_entry(rng, i)).collect();
            let keyed = assign_log_keys(&entries);
            let base_kw = (*rng.pick(QUERY_PARTS)).to_string();
            let ext_kw = format!("{base_kw}{}", rng.pick(QUERY_PARTS));
            let level = *rng.pick(SPECIFIC_LEVELS);
            let key_set = |filter: LogFilter| -> HashSet<String> {
                filter_keyed_logs(&keyed, &filter)
                    .into_iter()
                    .map(|row| row.key)
                    .collect()
            };
            let all_base = key_set(LogFilter::new(LogLevelFilter::All, base_kw.clone()));
            let level_base = key_set(LogFilter::new(level, base_kw));
            let level_ext = key_set(LogFilter::new(level, ext_kw));
            check_true(level_base.is_subset(&all_base), || {
                format!("level filter widened results: {level_base:?} not in {all_base:?}")
            })?;
            check_true(level_ext.is_subset(&level_base), || {
                format!("extended keyword widened results: {level_ext:?} not in {level_base:?}")
            })?;
            check_eq(key_set(LogFilter::default()).len(), len, "default filter")
        },
    );
}

#[test]
fn format_list_is_total_preserves_items_and_matches_locale() {
    check_prop("format_list_invariants", 0xC33E_0000_0001, 400, |rng, _| {
        let len = rng.next_usize_inclusive(0, 8);
        let mut items = Vec::with_capacity(len);
        for i in 0..len {
            if rng.next_range(8) == 0 {
                items.push(String::new());
            } else {
                items.push(format!("it{i}_{}", rng.string_from(ASCII_ALNUM, 1, 6)));
            }
        }
        for locale in Locale::ALL {
            let rendered = format_list(&items, locale);
            if items.is_empty() {
                check_eq(rendered, String::new(), "empty list")?;
                continue;
            }
            if items.len() == 1 {
                check_eq(rendered.as_str(), items[0].as_str(), "single item list")?;
                continue;
            }
            let mut cursor = 0;
            for item in items.iter().filter(|s| !s.is_empty()) {
                let pos = rendered[cursor..]
                    .find(item.as_str())
                    .ok_or_else(|| format!("missing {item:?} in {rendered:?} ({locale:?})"))?;
                cursor += pos + item.len();
            }
            let marker = match locale {
                Locale::En => " & ",
                Locale::Zh => "和",
                Locale::Ja => "、",
                Locale::De => " und ",
            };
            check_true(rendered.contains(marker), || {
                format!("missing marker {marker:?} in {rendered:?}")
            })?;
        }
        Ok(())
    });
}

#[test]
fn format_iso_utc_and_parse_ts_ms_round_trip() {
    const MIN_MS: i64 = 0;
    const MAX_MS: i64 = 4_102_444_800_000;
    check_prop(
        "format_iso_utc_round_trip",
        0xC33E_0000_0002,
        500,
        |rng, _| {
            let ms = rng.next_i64_inclusive(MIN_MS, MAX_MS);
            let iso = format_iso_utc(ms);
            check_true(is_valid_iso_utc(&iso), || format!("bad ISO shape: {iso:?}"))?;
            check_eq(parse_ts_ms(&iso), Some(ms), &format!("round-trip {iso}"))
        },
    );
}

#[test]
fn format_numbers_and_currency_respect_locale_separators() {
    check_prop(
        "format_numbers_and_currency",
        0xC33E_0000_0003,
        400,
        |rng, _| {
            let raw = rng.next_i64_inclusive(-1_000_000_000, 1_000_000_000) as f64 / 100.0;
            let digits = rng.next_usize_inclusive(0, 4);
            for locale in Locale::ALL {
                let num = format_number(raw, locale);
                let dec = format_decimal(raw, locale, digits);
                let usd = format_currency_usd(raw, locale, digits);
                check_true(
                    !num.is_empty() && !dec.is_empty() && !usd.is_empty(),
                    || format!("empty output for {raw} in {locale:?}"),
                )?;
                if locale == Locale::De {
                    check_true(usd.ends_with(" $"), || format!("bad De usd: {usd:?}"))?;
                } else if locale == Locale::Zh {
                    check_true(usd.contains("US$"), || format!("bad Zh usd: {usd:?}"))?;
                } else {
                    check_true(usd.contains('$'), || format!("bad usd: {usd:?}"))?;
                }
                if raw.abs() >= 1000.0 {
                    let sep = if locale == Locale::De { '.' } else { ',' };
                    check_true(num.contains(sep), || {
                        format!("missing sep {sep:?} in {num:?} ({locale:?})")
                    })?;
                }
                check_eq(format_number(f64::NAN, locale), "—".to_string(), "NaN num")?;
                check_eq(
                    format_currency_usd(f64::INFINITY, locale, digits),
                    "—".to_string(),
                    "Inf usd",
                )?;
            }
            Ok(())
        },
    );
}

#[test]
fn format_relative_time_is_total_and_monotonic_at_boundaries() {
    const BASE_NOW: i64 = 1_796_990_400_000;
    check_prop(
        "format_relative_time_invariants",
        0xC33E_0000_0004,
        400,
        |rng, _| {
            let delta = rng.next_i64_inclusive(-86_400_000, 14 * 86_400_000);
            let ts = BASE_NOW - delta;
            for locale in Locale::ALL {
                let text = format_relative_time(ts, locale, BASE_NOW);
                check_true(!text.is_empty(), || {
                    format!("empty relative time for delta={delta}")
                })?;
                if delta < 0 {
                    check_eq(text, "—".to_string(), "future timestamp")?;
                } else if delta < 60_000 {
                    let expected = match locale {
                        Locale::Zh => "刚刚",
                        Locale::En => "just now",
                        Locale::Ja => "たった今",
                        Locale::De => "gerade eben",
                    };
                    check_eq(text, expected.to_string(), "just now label")?;
                }
            }
            Ok(())
        },
    );
}

#[test]
fn compare_semver_is_reflexive_antisymmetric_and_transitive() {
    check_prop(
        "compare_semver_order_axioms",
        0xD44F_1000_0001,
        600,
        |rng, _| {
            let a = random_semver_core(rng);
            let b = random_semver_core(rng);
            let c = random_semver_core(rng);
            check_eq(compare_semver(&a, &a), 0, "reflexivity")?;
            check_eq(
                compare_semver(&a, &b),
                -compare_semver(&b, &a),
                &format!("antisymmetry ({a}, {b})"),
            )?;
            let mut triple = [a, b, c];
            triple.sort_by(|x, y| compare_semver(x, y).cmp(&0));
            let [x, y, z] = &triple;
            let (xy, yz, xz) = (
                compare_semver(x, y),
                compare_semver(y, z),
                compare_semver(x, z),
            );
            check_true(xy <= 0 && yz <= 0 && xz <= 0, || {
                format!("transitivity failed for ({x}, {y}, {z})")
            })?;
            if xy < 0 || yz < 0 {
                check_true(xz < 0, || {
                    format!("strict transitivity failed for ({x}, {y}, {z})")
                })?;
            }
            Ok(())
        },
    );
}

#[test]
fn compare_semver_handles_arbitrary_version_noise_without_panicking() {
    const NOISE: &[char] = &[
        '0', '1', '9', '.', 'v', 'V', '-', '+', 'a', ' ', '\t', 'x', '中',
    ];
    check_prop(
        "compare_semver_total_on_noise",
        0xD44F_1000_0002,
        400,
        |rng, _| {
            let a = if rng.next_range(8) == 0 {
                format!("999999999999999999999999.0.{}", rng.next_range(3))
            } else {
                rng.string_from(NOISE, 0, 20)
            };
            let b = rng.string_from(NOISE, 0, 20);
            let cmp = compare_semver(&a, &b);
            check_true(matches!(cmp, -1..=1), || format!("unexpected cmp={cmp}"))?;
            check_eq(cmp, -compare_semver(&b, &a), "antisymmetry on noise")
        },
    );
}

#[test]
fn encode_uri_component_round_trips_with_local_decoder() {
    check_prop(
        "encode_uri_component_round_trip",
        0xE550_2000_0001,
        500,
        |rng, _| {
            let input = rng.mixed_utf8(0, 40);
            let encoded = encode_uri_component(&input);
            check_true(encoded.is_ascii(), || format!("non-ascii: {encoded:?}"))?;
            check_eq(decode_uri_component(&encoded)?, input, "round-trip")
        },
    );
}
