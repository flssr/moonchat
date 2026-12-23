//! Credential and token redaction helpers for log lines and exports.

fn char_len_at(text: &str, index: usize) -> usize {
    text[index..]
        .chars()
        .next()
        .map(char::len_utf8)
        .unwrap_or(1)
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn is_word_boundary(bytes: &[u8], index: usize) -> bool {
    index == 0 || !is_word_byte(bytes[index - 1])
}

fn is_key_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
}

fn is_key_start(bytes: &[u8], index: usize) -> bool {
    if index >= bytes.len() || !bytes[index].is_ascii_alphanumeric() {
        return false;
    }
    if index == 0 {
        return true;
    }
    let prev = bytes[index - 1];
    if prev.is_ascii_alphanumeric() || prev == b'_' {
        return false;
    }
    // Allow CLI flags like --api-key=val without re-entering mid-identifier after a hyphen.
    !(prev == b'-' && index >= 2 && bytes[index - 2].is_ascii_alphanumeric())
}

fn starts_with_ci(bytes: &[u8], pos: usize, needle: &str) -> bool {
    let needle = needle.as_bytes();
    let end = pos + needle.len();
    end <= bytes.len() && bytes[pos..end].eq_ignore_ascii_case(needle)
}

fn is_bearer_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'~' | b'+' | b'/' | b'=' | b'-')
}

fn redact_bearer(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if is_word_boundary(bytes, index) && starts_with_ci(bytes, index, "bearer") {
            let mut cursor = index + 6;
            let ws_start = cursor;
            while cursor < bytes.len() {
                let Some(ch) = text[cursor..].chars().next() else {
                    break;
                };
                if ch.is_whitespace() {
                    cursor += ch.len_utf8();
                } else {
                    break;
                }
            }
            if cursor > ws_start {
                let token_start = cursor;
                while cursor < bytes.len() && is_bearer_token_byte(bytes[cursor]) {
                    cursor += 1;
                }
                if cursor - token_start >= 4 {
                    out.push_str(&text[last..token_start]);
                    out.push_str("***");
                    last = cursor;
                    index = cursor;
                    continue;
                }
            }
        }
        index += char_len_at(text, index);
    }
    out.push_str(&text[last..]);
    out
}

fn redact_sk(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if is_word_boundary(bytes, index) && bytes[index..].starts_with(b"sk-") {
            let mut cursor = index + 3;
            let token_start = cursor;
            while cursor < bytes.len()
                && (bytes[cursor].is_ascii_alphanumeric()
                    || bytes[cursor] == b'_'
                    || bytes[cursor] == b'-')
            {
                cursor += 1;
            }
            if cursor - token_start >= 6 {
                out.push_str(&text[last..index]);
                out.push_str("sk-***");
                last = cursor;
                index = cursor;
                continue;
            }
        }
        index += char_len_at(text, index);
    }
    out.push_str(&text[last..]);
    out
}

fn is_jwt_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
}

fn redact_jwt(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if is_word_boundary(bytes, index) && text[index..].starts_with("eyJ") {
            let mut cursor = index;
            while cursor < bytes.len() && is_jwt_byte(bytes[cursor]) {
                cursor += 1;
            }
            let first_len = cursor - index;
            if first_len >= 4 && bytes.get(cursor) == Some(&b'.') {
                let second_start = cursor + 1;
                let mut second_end = second_start;
                while second_end < bytes.len() && is_jwt_byte(bytes[second_end]) {
                    second_end += 1;
                }
                if second_end > second_start && bytes.get(second_end) == Some(&b'.') {
                    let third_start = second_end + 1;
                    let mut third_end = third_start;
                    while third_end < bytes.len() && is_jwt_byte(bytes[third_end]) {
                        third_end += 1;
                    }
                    if third_end > third_start {
                        out.push_str(&text[last..index]);
                        out.push_str("eyJ***");
                        last = third_end;
                        index = third_end;
                        continue;
                    }
                }
            }
        }
        index += char_len_at(text, index);
    }
    out.push_str(&text[last..]);
    out
}

fn matches_any_ci(seg: &[u8], candidates: &[&str]) -> bool {
    candidates
        .iter()
        .any(|candidate| seg.eq_ignore_ascii_case(candidate.as_bytes()))
}

fn is_llm_prefix(seg: &[u8]) -> bool {
    seg.len() >= 3
        && seg[..3].eq_ignore_ascii_case(b"llm")
        && seg.iter().all(u8::is_ascii_alphabetic)
}

fn is_llm_compact_key(seg: &[u8]) -> bool {
    seg.len() >= 6
        && seg[..3].eq_ignore_ascii_case(b"llm")
        && seg[seg.len() - 3..].eq_ignore_ascii_case(b"key")
        && seg.iter().all(u8::is_ascii_alphabetic)
}

fn is_metadata_suffix(seg: &[u8]) -> bool {
    matches_any_ci(
        seg,
        &[
            "env",
            "name",
            "count",
            "len",
            "length",
            "configured",
            "enabled",
            "present",
            "missing",
            "ref",
        ],
    )
}

fn is_sensitive_key(key: &[u8]) -> bool {
    let segs: Vec<&[u8]> = key
        .split(|&byte| byte == b'_' || byte == b'-')
        .filter(|seg| !seg.is_empty())
        .collect();
    let Some(&last) = segs.last() else {
        return false;
    };
    // Process isolation treats every JK_SECRET_* env var as secret regardless of suffix.
    if segs
        .windows(2)
        .any(|pair| pair[0].eq_ignore_ascii_case(b"jk") && pair[1].eq_ignore_ascii_case(b"secret"))
    {
        return true;
    }
    if segs.len() >= 2 && segs[0].eq_ignore_ascii_case(b"has") {
        return false;
    }
    if matches_any_ci(
        last,
        &[
            "token",
            "secret",
            "passwd",
            "password",
            "authorization",
            "apikey",
            "accountkey",
            "accesstoken",
            "refreshtoken",
            "controltoken",
        ],
    ) || is_llm_compact_key(last)
    {
        return true;
    }
    if last.eq_ignore_ascii_case(b"key") && segs.len() >= 2 {
        let prev = segs[segs.len() - 2];
        if matches_any_ci(prev, &["api", "account", "secret"]) || is_llm_prefix(prev) {
            return true;
        }
    }
    // Mask prefixed secret env vars like MY_SECRET_VALUE while keeping metadata readable.
    segs.len() >= 2
        && segs.iter().any(|seg| seg.eq_ignore_ascii_case(b"secret"))
        && !is_metadata_suffix(last)
}

fn try_credential_match(text: &str, start: usize) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    if !is_key_start(bytes, start) {
        return None;
    }
    let mut keyword_end = start;
    while keyword_end < bytes.len() && is_key_byte(bytes[keyword_end]) {
        keyword_end += 1;
    }
    if keyword_end == start || !bytes[keyword_end - 1].is_ascii_alphanumeric() {
        return None;
    }
    let mut cursor = keyword_end;
    if cursor < bytes.len() && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
        cursor += 1;
    }
    while cursor < bytes.len() {
        let ch = text[cursor..].chars().next()?;
        if ch.is_whitespace() {
            cursor += ch.len_utf8();
        } else {
            break;
        }
    }
    if cursor >= bytes.len() || (bytes[cursor] != b':' && bytes[cursor] != b'=') {
        return None;
    }
    // Classify only after finding a separator so prose words avoid segment allocation.
    if !is_sensitive_key(&bytes[start..keyword_end]) {
        return None;
    }
    cursor += 1;
    while cursor < bytes.len() {
        let ch = text[cursor..].chars().next()?;
        if ch.is_whitespace() {
            cursor += ch.len_utf8();
        } else {
            break;
        }
    }
    if cursor < bytes.len() && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
        cursor += 1;
    }
    let value_start = cursor;
    while cursor < bytes.len() {
        let ch = text[cursor..].chars().next()?;
        if ch.is_whitespace() || matches!(ch, '"' | '\'' | ',' | ';' | '}' | ']') {
            break;
        }
        cursor += ch.len_utf8();
    }
    if cursor == value_start {
        return None;
    }
    Some((value_start, cursor))
}

fn redact_credentials(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if let Some((value_start, value_end)) = try_credential_match(text, index) {
            out.push_str(&text[last..value_start]);
            out.push_str("***");
            last = value_end;
            index = value_end;
            continue;
        }
        index += char_len_at(text, index);
    }
    out.push_str(&text[last..]);
    out
}

pub fn redact_secrets(text: &str) -> String {
    let step = redact_bearer(text);
    let step = redact_sk(&step);
    let step = redact_jwt(&step);
    redact_credentials(&step)
}
