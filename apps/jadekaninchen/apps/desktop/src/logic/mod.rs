//! Pure state machines, validators and view-model derivations ported from the old UI.

pub mod account_detail;
pub mod batch;
pub mod log_filter;
pub mod memory;
pub mod mood;
pub mod navigation;
pub mod onboarding;
pub mod persona;
pub mod preset;
pub mod settings;
pub mod shortcuts;

/// Shared http(s) authority check; callers decide whether blank input is allowed.
pub(crate) fn is_http_url(value: &str) -> bool {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    let rest = if bytes
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"https://"))
    {
        &trimmed[8..]
    } else if bytes
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"http://"))
    {
        &trimmed[7..]
    } else {
        return false;
    };
    let authority = rest
        .split(|ch| ch == '/' || ch == '?' || ch == '#')
        .next()
        .unwrap_or("");
    if authority.is_empty() {
        return false;
    }
    let host_port = match authority.rfind('@') {
        Some(index) => &authority[index + 1..],
        None => authority,
    };
    if host_port.is_empty() {
        return false;
    }
    if let Some(stripped) = host_port.strip_prefix('[') {
        let Some(end) = stripped.find(']') else {
            return false;
        };
        if end == 0 {
            return false;
        }
        let after = &stripped[end + 1..];
        if after.is_empty() {
            return true;
        }
        return match after.strip_prefix(':') {
            Some(port) => {
                port.is_empty()
                    || (port.chars().all(|ch| ch.is_ascii_digit()) && port.parse::<u16>().is_ok())
            }
            None => false,
        };
    }
    let (host, port) = match host_port.find(':') {
        Some(index) => (&host_port[..index], Some(&host_port[index + 1..])),
        None => (host_port, None),
    };
    if host.is_empty() || host.chars().any(|ch| ch.is_whitespace() || ch == '\\') {
        return false;
    }
    if let Some(port) = port {
        if !port.is_empty()
            && !(port.chars().all(|ch| ch.is_ascii_digit()) && port.parse::<u16>().is_ok())
        {
            return false;
        }
    }
    true
}

/// Strict external-link guard: only clean https URLs may be opened externally.
pub(crate) fn is_https_url(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed
        .as_bytes()
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"https://"))
        && !trimmed
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
        && is_http_url(trimmed)
}

#[cfg(test)]
mod tests {
    use super::{is_http_url, is_https_url};

    #[test]
    fn http_url_check_requires_scheme_and_host() {
        assert!(is_http_url("https://api.mondchat.com"));
        assert!(is_http_url("http://127.0.0.1:17890"));
        assert!(is_http_url("HTTPS://example.com/path?q=1"));
        assert!(is_http_url("http://[::1]:8080"));
        assert!(!is_http_url("api.mondchat.com"));
        assert!(!is_http_url("ftp://api.mondchat.com"));
        assert!(!is_http_url("https://"));
        assert!(!is_http_url("http://host:notaport"));
        assert!(!is_http_url("http://bad host"));
        assert!(!is_http_url("中文中文中文"));
        assert!(is_http_url("https://中文中文中文"));
    }

    #[test]
    fn https_url_guard_rejects_http_and_whitespace() {
        assert!(is_https_url("https://github.com/flssr/moonchat/releases"));
        assert!(!is_https_url("http://github.com/flssr/moonchat"));
        assert!(!is_https_url("https://github.com/ev il"));
        assert!(!is_https_url("javascript:alert(1)"));
    }
}
