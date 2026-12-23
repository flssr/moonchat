//! Locale-aware formatting, timestamp parsing and clock helpers.

use crate::i18n::Locale;
use std::time::{SystemTime, UNIX_EPOCH};
use time::format_description::well_known::Rfc3339;
use time::{Date, Month, OffsetDateTime, PrimitiveDateTime, Time, UtcOffset};

/// Accepts the timestamp shapes used by daemon DTOs and local clock helpers.
pub trait TsInput {
    fn timestamp_ms(&self) -> Option<i64>;
}

impl TsInput for i64 {
    fn timestamp_ms(&self) -> Option<i64> {
        Some(*self)
    }
}

impl TsInput for f64 {
    fn timestamp_ms(&self) -> Option<i64> {
        if self.is_finite() {
            Some(self.trunc() as i64)
        } else {
            None
        }
    }
}

impl TsInput for &str {
    fn timestamp_ms(&self) -> Option<i64> {
        parse_ts_ms(self)
    }
}

impl TsInput for String {
    fn timestamp_ms(&self) -> Option<i64> {
        parse_ts_ms(self)
    }
}

impl TsInput for &String {
    fn timestamp_ms(&self) -> Option<i64> {
        parse_ts_ms(self)
    }
}

impl TsInput for Option<i64> {
    fn timestamp_ms(&self) -> Option<i64> {
        *self
    }
}

impl TsInput for Option<f64> {
    fn timestamp_ms(&self) -> Option<i64> {
        self.as_ref().and_then(TsInput::timestamp_ms)
    }
}

impl TsInput for Option<&str> {
    fn timestamp_ms(&self) -> Option<i64> {
        self.and_then(parse_ts_ms)
    }
}

impl TsInput for Option<&String> {
    fn timestamp_ms(&self) -> Option<i64> {
        self.map(String::as_str).and_then(parse_ts_ms)
    }
}

impl TsInput for Option<String> {
    fn timestamp_ms(&self) -> Option<i64> {
        self.as_deref().and_then(parse_ts_ms)
    }
}

pub fn normalize_locale(raw: Option<&str>) -> Option<Locale> {
    Locale::normalize(raw)
}

pub fn now_ms() -> i64 {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(delta) => delta.as_millis() as i64,
        Err(error) => -(error.duration().as_millis() as i64),
    }
}

fn parse_naive_iso_utc(text: &str) -> Option<i64> {
    let (base, fraction) = match text.split_once('.') {
        Some((base, frac)) => {
            if frac.is_empty() || !frac.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (base, Some(frac))
        }
        None => (text, None),
    };
    let (date_part, time_part) = match base.find(['T', ' ']) {
        Some(index) => (&base[..index], Some(&base[index + 1..])),
        None => (base, None),
    };
    let mut date_parts = date_part.split('-');
    let year: i32 = date_parts.next()?.parse().ok()?;
    let month_num: u8 = date_parts.next()?.parse().ok()?;
    let day: u8 = date_parts.next()?.parse().ok()?;
    if date_parts.next().is_some() {
        return None;
    }
    let month = Month::try_from(month_num).ok()?;
    let date = Date::from_calendar_date(year, month, day).ok()?;
    let (hour, minute, second) = match time_part {
        Some(time_text) => {
            let clean = time_text.strip_suffix('Z').unwrap_or(time_text);
            let mut parts = clean.split(':');
            let hour: u8 = parts.next()?.parse().ok()?;
            let minute: u8 = parts.next()?.parse().ok()?;
            let second: u8 = match parts.next() {
                Some(value) => value.parse().ok()?,
                None => 0,
            };
            if parts.next().is_some() {
                return None;
            }
            (hour, minute, second)
        }
        None => (0, 0, 0),
    };
    let millis: u16 = match fraction {
        Some(frac) => {
            let mut digits: String = frac.chars().take(3).collect();
            while digits.len() < 3 {
                digits.push('0');
            }
            digits.parse().ok()?
        }
        None => 0,
    };
    let time = Time::from_hms_milli(hour, minute, second, millis).ok()?;
    let dt = PrimitiveDateTime::new(date, time).assume_utc();
    Some(
        dt.unix_timestamp()
            .saturating_mul(1000)
            .saturating_add(dt.millisecond() as i64),
    )
}

pub fn parse_ts_ms(raw: &str) -> Option<i64> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    if let Ok(dt) = OffsetDateTime::parse(text, &Rfc3339) {
        return Some(
            dt.unix_timestamp()
                .saturating_mul(1000)
                .saturating_add(dt.millisecond() as i64),
        );
    }
    parse_naive_iso_utc(text)
}

fn ms_to_utc(ms: i64) -> Option<OffsetDateTime> {
    OffsetDateTime::from_unix_timestamp_nanos(ms as i128 * 1_000_000).ok()
}

pub fn local_offset_or_utc() -> UtcOffset {
    UtcOffset::current_local_offset().unwrap_or(UtcOffset::UTC)
}

fn local_from_ms(ms: i64) -> Option<OffsetDateTime> {
    Some(ms_to_utc(ms)?.to_offset(local_offset_or_utc()))
}

pub fn format_iso_utc(ms: i64) -> String {
    match ms_to_utc(ms) {
        Some(dt) => {
            let dt = dt.to_offset(UtcOffset::UTC);
            format!(
                "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
                dt.year(),
                u8::from(dt.month()),
                dt.day(),
                dt.hour(),
                dt.minute(),
                dt.second(),
                dt.millisecond()
            )
        }
        None => String::new(),
    }
}

fn group_sep(locale: Locale) -> &'static str {
    if locale == Locale::De {
        "."
    } else {
        ","
    }
}

fn decimal_sep(locale: Locale) -> &'static str {
    if locale == Locale::De {
        ","
    } else {
        "."
    }
}

fn group_digits(digits: &str, sep: &str) -> String {
    let len = digits.len();
    if len <= 3 {
        return digits.to_string();
    }
    let mut out = String::with_capacity(len + (len / 3) * sep.len());
    let first = len % 3;
    let mut index = 0;
    if first > 0 {
        out.push_str(&digits[..first]);
        index = first;
    }
    while index < len {
        if !out.is_empty() {
            out.push_str(sep);
        }
        out.push_str(&digits[index..index + 3]);
        index += 3;
    }
    out
}

fn format_number_groups(
    value: f64,
    locale: Locale,
    min_fraction: usize,
    max_fraction: usize,
    trim: bool,
) -> String {
    if !value.is_finite() {
        return "—".to_string();
    }
    let negative = value < 0.0;
    let abs = value.abs();
    let max = max_fraction.min(20);
    let min = min_fraction.min(max);
    let mut formatted = format!("{:.*}", max, abs);
    if trim && max > min {
        if let Some(dot) = formatted.find('.') {
            let mut end = formatted.len();
            while end > dot + 1 + min && formatted.as_bytes()[end - 1] == b'0' {
                end -= 1;
            }
            formatted.truncate(end);
            if formatted.ends_with('.') {
                formatted.pop();
            }
        }
    }
    let (int_part, frac_part) = match formatted.find('.') {
        Some(index) => (&formatted[..index], Some(&formatted[index + 1..])),
        None => (formatted.as_str(), None),
    };
    let grouped = group_digits(int_part, group_sep(locale));
    let mut out = String::new();
    if negative {
        out.push('-');
    }
    out.push_str(&grouped);
    if let Some(frac) = frac_part {
        if !frac.is_empty() {
            out.push_str(decimal_sep(locale));
            out.push_str(frac);
        }
    }
    out
}

pub fn format_number(value: f64, locale: Locale) -> String {
    format_number_groups(value, locale, 0, 3, true)
}

pub fn format_decimal(value: f64, locale: Locale, max_fraction_digits: usize) -> String {
    format_number_groups(value, locale, 0, max_fraction_digits, true)
}

pub fn format_currency_usd(value: f64, locale: Locale, fraction_digits: usize) -> String {
    if !value.is_finite() {
        return "—".to_string();
    }
    let digits = format_number_groups(value.abs(), locale, fraction_digits, fraction_digits, false);
    let sign = if value < 0.0 { "-" } else { "" };
    match locale {
        Locale::De => format!("{sign}{digits} $"),
        Locale::Zh => format!("{sign}US${digits}"),
        Locale::En | Locale::Ja => format!("{sign}${digits}"),
    }
}

const MONTH_NAMES: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

fn format_medium_date(dt: OffsetDateTime, locale: Locale) -> String {
    let year = dt.year();
    let month = u8::from(dt.month());
    let day = dt.day();
    match locale {
        Locale::Zh | Locale::Ja => format!("{year}年{month}月{day}日"),
        Locale::En => format!("{} {}, {}", MONTH_NAMES[(month - 1) as usize], day, year),
        Locale::De => format!("{day:02}.{month:02}.{year:04}"),
    }
}

fn hour_12(hour: u8) -> (u8, &'static str) {
    let suffix = if hour < 12 { "AM" } else { "PM" };
    let base = hour % 12;
    (if base == 0 { 12 } else { base }, suffix)
}

pub fn format_datetime(ts: impl TsInput, locale: Locale) -> String {
    let Some(ms) = ts.timestamp_ms() else {
        return "—".to_string();
    };
    let Some(dt) = local_from_ms(ms) else {
        return "—".to_string();
    };
    let date = format_medium_date(dt, locale);
    match locale {
        Locale::En => {
            let (hour, suffix) = hour_12(dt.hour());
            format!("{date}, {hour}:{:02} {suffix}", dt.minute())
        }
        Locale::De => format!("{date}, {:02}:{:02}", dt.hour(), dt.minute()),
        Locale::Zh | Locale::Ja => format!("{date} {:02}:{:02}", dt.hour(), dt.minute()),
    }
}

pub fn format_short_date(ts: impl TsInput, locale: Locale) -> String {
    let Some(ms) = ts.timestamp_ms() else {
        return "—".to_string();
    };
    let Some(dt) = local_from_ms(ms) else {
        return "—".to_string();
    };
    format_medium_date(dt, locale)
}

pub fn format_short_clock(ts: impl TsInput, locale: Locale) -> String {
    let Some(ms) = ts.timestamp_ms() else {
        return "—".to_string();
    };
    let Some(dt) = local_from_ms(ms) else {
        return "—".to_string();
    };
    match locale {
        Locale::En => {
            let (hour, suffix) = hour_12(dt.hour());
            format!("{hour:02}:{:02} {suffix}", dt.minute())
        }
        _ => format!("{:02}:{:02}", dt.hour(), dt.minute()),
    }
}

fn just_now_label(locale: Locale) -> &'static str {
    match locale {
        Locale::Zh => "刚刚",
        Locale::En => "just now",
        Locale::Ja => "たった今",
        Locale::De => "gerade eben",
    }
}

fn plural_en(n: i64, singular: &str, plural: &str) -> String {
    if n == 1 {
        format!("1 {singular} ago")
    } else {
        format!("{n} {plural} ago")
    }
}

fn relative_minute(n: i64, locale: Locale) -> String {
    match locale {
        Locale::Zh => format!("{n}分钟前"),
        Locale::En => plural_en(n, "minute", "minutes"),
        Locale::Ja => format!("{n}分前"),
        Locale::De => {
            if n == 1 {
                "vor 1 Minute".to_string()
            } else {
                format!("vor {n} Minuten")
            }
        }
    }
}

fn relative_hour(n: i64, locale: Locale) -> String {
    match locale {
        Locale::Zh => format!("{n}小时前"),
        Locale::En => plural_en(n, "hour", "hours"),
        Locale::Ja => format!("{n}時間前"),
        Locale::De => {
            if n == 1 {
                "vor 1 Stunde".to_string()
            } else {
                format!("vor {n} Stunden")
            }
        }
    }
}

fn relative_day(n: i64, locale: Locale) -> String {
    match locale {
        Locale::Zh => format!("{n}天前"),
        Locale::En => plural_en(n, "day", "days"),
        Locale::Ja => format!("{n}日前"),
        Locale::De => {
            if n == 1 {
                "vor 1 Tag".to_string()
            } else {
                format!("vor {n} Tagen")
            }
        }
    }
}

pub fn format_relative_time(ts: impl TsInput, locale: Locale, now_ms: i64) -> String {
    let Some(time) = ts.timestamp_ms() else {
        return "—".to_string();
    };
    let delta = now_ms.saturating_sub(time);
    if delta < 0 {
        return "—".to_string();
    }
    let minutes = delta / 60_000;
    if minutes < 1 {
        return just_now_label(locale).to_string();
    }
    let hours = minutes / 60;
    let days = hours / 24;
    if days >= 7 {
        return match local_from_ms(time) {
            Some(dt) => format_medium_date(dt, locale),
            None => "—".to_string(),
        };
    }
    if minutes < 60 {
        return relative_minute(minutes, locale);
    }
    if hours < 24 {
        return relative_hour(hours, locale);
    }
    relative_day(days, locale)
}

pub fn format_duration_human(ms: f64, locale: Locale) -> String {
    if !ms.is_finite() || ms < 0.0 {
        return "—".to_string();
    }
    let (second, minute, hour, day) = match locale {
        Locale::Zh => ("秒", "分钟", "小时", "天"),
        Locale::En => ("s", "min", "h", "d"),
        Locale::Ja => ("秒", "分", "時間", "日"),
        Locale::De => ("Sek.", "Min.", "Std.", "T."),
    };
    let join = |value: f64, unit: &str| format!("{} {}", format_decimal(value, locale, 1), unit);
    if ms == 0.0 {
        return join(0.0, second);
    }
    if ms < 60_000.0 {
        return join(ms / 1000.0, second);
    }
    if ms < 3_600_000.0 {
        return join(ms / 60_000.0, minute);
    }
    if ms < 86_400_000.0 {
        return join(ms / 3_600_000.0, hour);
    }
    join(ms / 86_400_000.0, day)
}

pub fn format_list<T: AsRef<str>>(items: &[T], locale: Locale) -> String {
    let parts: Vec<&str> = items.iter().map(AsRef::as_ref).collect();
    if parts.is_empty() {
        return String::new();
    }
    if parts.len() == 1 {
        return parts[0].to_string();
    }
    let (last, rest) = parts.split_last().expect("non-empty list");
    match locale {
        Locale::En => {
            if rest.len() == 1 {
                format!("{} & {}", rest[0], last)
            } else {
                format!("{}, & {}", rest.join(", "), last)
            }
        }
        Locale::Zh => {
            if rest.len() == 1 {
                format!("{}和{}", rest[0], last)
            } else {
                format!("{}和{}", rest.join("、"), last)
            }
        }
        Locale::Ja => parts.join("、"),
        Locale::De => {
            if rest.len() == 1 {
                format!("{} und {}", rest[0], last)
            } else {
                format!("{} und {}", rest.join(", "), last)
            }
        }
    }
}

pub fn format_clock_time(ts: impl TsInput) -> String {
    let Some(ms) = ts.timestamp_ms() else {
        return "--:--:--".to_string();
    };
    let Some(dt) = local_from_ms(ms) else {
        return "--:--:--".to_string();
    };
    format!("{:02}:{:02}:{:02}", dt.hour(), dt.minute(), dt.second())
}

pub fn format_log_time(ts: &str) -> String {
    let Some(ms) = parse_ts_ms(ts) else {
        return ts.to_string();
    };
    let Some(dt) = local_from_ms(ms) else {
        return ts.to_string();
    };
    format!(
        "{:02}:{:02}:{:02}.{:03}",
        dt.hour(),
        dt.minute(),
        dt.second(),
        dt.millisecond()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local_ms(year: i32, month: u8, day: u8, h: u8, m: u8, s: u8) -> i64 {
        let offset = local_offset_or_utc();
        let date = Date::from_calendar_date(year, Month::try_from(month).unwrap(), day).unwrap();
        let time = Time::from_hms(h, m, s).unwrap();
        let dt = PrimitiveDateTime::new(date, time).assume_offset(offset);
        dt.unix_timestamp() * 1000 + dt.millisecond() as i64
    }

    #[test]
    fn parses_iso_timestamps_and_formats_iso_utc() {
        assert_eq!(parse_ts_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_ts_ms("1970-01-01T00:00:01.500Z"), Some(1500));
        assert_eq!(
            parse_ts_ms("2026-12-11T12:00:00.000Z"),
            Some(1_796_990_400_000)
        );
        assert_eq!(
            parse_ts_ms("2026-12-11T20:00:00+08:00"),
            Some(1_796_990_400_000)
        );
        assert_eq!(parse_ts_ms("2026-12-11 12:00:00"), Some(1_796_990_400_000));
        assert_eq!(parse_ts_ms("2026-12-11"), Some(1_796_947_200_000));
        assert_eq!(parse_ts_ms("not-a-date"), None);
        assert_eq!(parse_ts_ms(""), None);
        assert_eq!(
            format_iso_utc(1_796_990_400_000),
            "2026-12-11T12:00:00.000Z"
        );
        assert!(now_ms() > 1_600_000_000_000);
    }

    #[test]
    fn numbers_follow_locale_separators() {
        assert!(format_number(12345.0, Locale::En).contains("12,345"));
        assert!(format_number(12345.0, Locale::De).contains("12.345"));
        assert_eq!(format_number(f64::NAN, Locale::En), "—");
        assert_eq!(format_decimal(0.4, Locale::Zh, 1), "0.4");
        assert_eq!(format_decimal(0.4, Locale::De, 1), "0,4");
        assert_eq!(format_decimal(3.0, Locale::En, 1), "3");
        assert_eq!(format_currency_usd(12.5, Locale::En, 2), "$12.50");
        assert_eq!(format_currency_usd(12.5, Locale::De, 2), "12,50 $");
        assert_eq!(format_currency_usd(12.5, Locale::Zh, 2), "US$12.50");
    }

    #[test]
    fn dates_render_per_locale() {
        let dt = PrimitiveDateTime::new(
            Date::from_calendar_date(2026, Month::December, 11).unwrap(),
            Time::from_hms(14, 5, 0).unwrap(),
        )
        .assume_utc();
        assert_eq!(format_medium_date(dt, Locale::En), "Dec 11, 2026");
        assert_eq!(format_medium_date(dt, Locale::Zh), "2026年12月11日");
        assert_eq!(format_medium_date(dt, Locale::De), "11.12.2026");
        let now = local_ms(2026, 12, 11, 12, 0, 0);
        assert_eq!(format_datetime(now, Locale::Ja), "2026年12月11日 12:00");
        assert_eq!(format_short_date(now, Locale::En), "Dec 11, 2026");
        assert_eq!(format_short_clock(now, Locale::En), "12:00 PM");
        assert_eq!(format_short_clock(now, Locale::Zh), "12:00");
        assert_eq!(format_clock_time(now), "12:00:00");
        assert_eq!(format_clock_time("not-a-date"), "--:--:--");
        assert_eq!(format_clock_time(None::<&str>), "--:--:--");
    }

    #[test]
    fn clock_time_pads_every_field_to_two_digits() {
        // Direct zero-padding pin for format_clock_time: single-digit hours,
        // minutes and seconds must not collapse the fixed-width clock face.
        assert_eq!(
            format_clock_time(local_ms(2026, 12, 11, 3, 4, 5)),
            "03:04:05"
        );
        assert_eq!(
            format_clock_time(local_ms(2026, 12, 11, 0, 0, 0)),
            "00:00:00"
        );
        assert_eq!(
            format_clock_time(local_ms(2026, 12, 11, 9, 8, 7)),
            "09:08:07"
        );
        assert_eq!(
            format_clock_time(local_ms(2026, 12, 11, 23, 59, 59)),
            "23:59:59"
        );
    }

    #[test]
    fn log_time_is_local_clock_with_millis() {
        let offset = local_offset_or_utc();
        let date = Date::from_calendar_date(2026, Month::December, 11).unwrap();
        let time = Time::from_hms_milli(3, 4, 5, 678).unwrap();
        let dt = PrimitiveDateTime::new(date, time).assume_offset(offset);
        let ms = dt.unix_timestamp() * 1000 + dt.millisecond() as i64;
        let iso = format_iso_utc(ms);
        assert_eq!(format_log_time(&iso), "03:04:05.678");
        assert_eq!(format_log_time("invalid"), "invalid");
    }

    #[test]
    fn relative_time_and_duration_match_old_tests() {
        let now = local_ms(2026, 12, 11, 12, 0, 0);
        assert_eq!(format_relative_time(now - 20_000, Locale::Zh, now), "刚刚");
        assert_eq!(
            format_relative_time(now - 20_000, Locale::En, now),
            "just now"
        );
        assert_eq!(
            format_relative_time(now - 20_000, Locale::Ja, now),
            "たった今"
        );
        assert_eq!(
            format_relative_time(now - 20_000, Locale::De, now),
            "gerade eben"
        );
        let three_min_ago = now - 3 * 60_000;
        for locale in Locale::ALL {
            assert!(format_relative_time(three_min_ago, locale, now).contains('3'));
        }
        assert!(format_relative_time(now - 2 * 3_600_000, Locale::Zh, now).contains('2'));
        assert!(format_relative_time(now - 3 * 86_400_000, Locale::Zh, now).contains('3'));
        assert_eq!(format_relative_time(now + 60_000, Locale::En, now), "—");
        assert_eq!(format_relative_time(None::<&str>, Locale::En, now), "—");

        assert_eq!(format_duration_human(3000.0, Locale::Zh), "3 秒");
        assert_eq!(format_duration_human(400.0, Locale::Zh), "0.4 秒");
        assert_eq!(format_duration_human(1_800_000.0, Locale::Zh), "30 分钟");
        assert_eq!(format_duration_human(3_600_000.0, Locale::Zh), "1 小时");
        assert_eq!(format_duration_human(0.0, Locale::Zh), "0 秒");
        assert_eq!(format_duration_human(90_000.0, Locale::En), "1.5 min");
        assert_eq!(format_duration_human(3000.0, Locale::En), "3 s");
        assert_eq!(format_duration_human(3000.0, Locale::Ja), "3 秒");
        assert_eq!(format_duration_human(3000.0, Locale::De), "3 Sek.");
        assert_eq!(format_duration_human(1_800_000.0, Locale::Ja), "30 分");
        assert_eq!(format_duration_human(3_600_000.0, Locale::De), "1 Std.");
        assert_eq!(format_duration_human(-1.0, Locale::En), "—");
    }

    #[test]
    fn list_formatting_localizes_conjunction() {
        assert_eq!(format_list(&["G1", "G2"], Locale::En), "G1 & G2");
        assert!(format_list(&["G1", "G2"], Locale::Zh).contains("G1"));
        assert!(format_list(&["G1", "G2"], Locale::De).contains("G2"));
        assert_eq!(format_list(&[] as &[&str], Locale::En), "");
        assert_eq!(format_list(&["only"], Locale::En), "only");
    }
}
