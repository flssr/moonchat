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

fn is_boundary_after(bytes: &[u8], index: usize) -> bool {
    index == bytes.len() || !is_word_byte(bytes[index])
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

fn optional_sep_keyword_end(bytes: &[u8], pos: usize, prefix: &str, suffix: &str) -> Option<usize> {
    if !starts_with_ci(bytes, pos, prefix) {
        return None;
    }
    let mut cursor = pos + prefix.len();
    if cursor < bytes.len() && (bytes[cursor] == b'_' || bytes[cursor] == b'-') {
        cursor += 1;
    }
    if !starts_with_ci(bytes, cursor, suffix) {
        return None;
    }
    cursor += suffix.len();
    is_boundary_after(bytes, cursor).then_some(cursor)
}

fn llm_keyword_end(bytes: &[u8], pos: usize) -> Option<usize> {
    if !starts_with_ci(bytes, pos, "llm") {
        return None;
    }
    let mut cursor = pos + 3;
    while cursor < bytes.len() && bytes[cursor].is_ascii_alphabetic() {
        cursor += 1;
    }
    if cursor < bytes.len() && (bytes[cursor] == b'_' || bytes[cursor] == b'-') {
        let mut next = cursor + 1;
        // Match snake_case/kebab-case forms such as llm_api_key and llm-api-key.
        if starts_with_ci(bytes, next, "api") {
            next += 3;
            if next < bytes.len() && (bytes[next] == b'_' || bytes[next] == b'-') {
                next += 1;
            }
        }
        if starts_with_ci(bytes, next, "key") && is_boundary_after(bytes, next + 3) {
            return Some(next + 3);
        }
    }
    if cursor >= pos + 6
        && starts_with_ci(bytes, cursor - 3, "key")
        && is_boundary_after(bytes, cursor)
    {
        return Some(cursor);
    }
    None
}

fn fixed_keyword_end(bytes: &[u8], pos: usize, keyword: &str) -> Option<usize> {
    if !starts_with_ci(bytes, pos, keyword) {
        return None;
    }
    let end = pos + keyword.len();
    is_boundary_after(bytes, end).then_some(end)
}

fn credential_keyword_end(bytes: &[u8], pos: usize) -> Option<usize> {
    if let Some(end) = optional_sep_keyword_end(bytes, pos, "account", "key") {
        return Some(end);
    }
    if let Some(end) = llm_keyword_end(bytes, pos) {
        return Some(end);
    }
    if let Some(end) = optional_sep_keyword_end(bytes, pos, "api", "key") {
        return Some(end);
    }
    if let Some(end) = optional_sep_keyword_end(bytes, pos, "access", "token") {
        return Some(end);
    }
    if let Some(end) = optional_sep_keyword_end(bytes, pos, "refresh", "token") {
        return Some(end);
    }
    for keyword in [
        "token",
        "secret",
        "passwd",
        "password",
        "authorization",
        "x-jk-token",
        "jadekaninchen_llm_api_key",
    ] {
        if let Some(end) = fixed_keyword_end(bytes, pos, keyword) {
            return Some(end);
        }
    }
    None
}

fn try_credential_match(text: &str, start: usize) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    if !is_word_boundary(bytes, start) {
        return None;
    }
    let keyword_end = credential_keyword_end(bytes, start)?;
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
