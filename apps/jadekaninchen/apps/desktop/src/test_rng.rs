//! Seeded zero-dependency PRNG and shared invariant-test helpers.

pub(crate) const ASCII_ALNUM: &[char] = &[
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's',
    't', 'u', 'v', 'w', 'x', 'y', 'z', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L',
    'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '0', '1', '2', '3', '4',
    '5', '6', '7', '8', '9',
];

pub(crate) const TOKEN_CHARS: &[char] = &[
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's',
    't', 'u', 'v', 'w', 'x', 'y', 'z', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L',
    'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '0', '1', '2', '3', '4',
    '5', '6', '7', '8', '9', '_', '-',
];

pub(crate) const MIXED_UTF8_CHARS: &[char] = &[
    'a', 'b', 'Z', '0', '9', '-', '_', '.', '~', ' ', '/', ':', '?', '#', '[', ']', '@', '!', '$',
    '&', '\'', '(', ')', '*', '+', ',', ';', '=', '%', '"', '\\', '\n', '\t', '中', '文', '兔',
    '子', 'あ', 'い', 'ä', 'ö', 'ü', 'ß', 'é', '🐰', '，', '、',
];

#[derive(Clone, Debug)]
pub(crate) struct TestRng {
    seed: u64,
    state: u64,
}

impl TestRng {
    pub(crate) fn new(seed: u64) -> Self {
        // xorshift64 has an absorbing fixed point at 0.
        let initial = if seed == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            seed
        };
        Self {
            seed,
            state: initial,
        }
    }

    pub(crate) fn seed(&self) -> u64 {
        self.seed
    }

    pub(crate) fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.state = x;
        x
    }

    pub(crate) fn next_range(&mut self, upper: usize) -> usize {
        assert!(upper > 0, "next_range upper bound must be positive");
        (self.next_u64() as usize) % upper
    }

    pub(crate) fn next_usize_inclusive(&mut self, low: usize, high: usize) -> usize {
        assert!(low <= high, "invalid inclusive range {low}..={high}");
        low + self.next_range(high - low + 1)
    }

    pub(crate) fn next_i64_inclusive(&mut self, low: i64, high: i64) -> i64 {
        assert!(low <= high, "invalid inclusive range {low}..={high}");
        let span = (high as i128 - low as i128) as u128 + 1;
        let offset = (self.next_u64() as u128) % span;
        (low as i128 + offset as i128) as i64
    }

    pub(crate) fn next_bool(&mut self) -> bool {
        self.next_u64() & 1 == 1
    }

    pub(crate) fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        assert!(!items.is_empty(), "pick requires a non-empty slice");
        &items[self.next_range(items.len())]
    }

    pub(crate) fn string_from(
        &mut self,
        alphabet: &[char],
        min_len: usize,
        max_len: usize,
    ) -> String {
        let len = self.next_usize_inclusive(min_len, max_len);
        let mut out = String::with_capacity(len);
        for _ in 0..len {
            out.push(*self.pick(alphabet));
        }
        out
    }

    pub(crate) fn ascii_token(&mut self, min_len: usize, max_len: usize) -> String {
        self.string_from(TOKEN_CHARS, min_len, max_len)
    }

    pub(crate) fn mixed_utf8(&mut self, min_len: usize, max_len: usize) -> String {
        self.string_from(MIXED_UTF8_CHARS, min_len, max_len)
    }
}

pub(crate) fn check_eq<T: PartialEq + std::fmt::Debug>(
    left: T,
    right: T,
    label: &str,
) -> Result<(), String> {
    if left == right {
        Ok(())
    } else {
        Err(format!("{label}: left={left:?}, right={right:?}"))
    }
}

pub(crate) fn check_true(cond: bool, msg: impl FnOnce() -> String) -> Result<(), String> {
    if cond {
        Ok(())
    } else {
        Err(msg())
    }
}

pub(crate) fn check_prop<F>(name: &str, seed: u64, iterations: usize, mut body: F)
where
    F: FnMut(&mut TestRng, usize) -> Result<(), String>,
{
    let mut rng = TestRng::new(seed);
    for iter in 0..iterations {
        if let Err(reason) = body(&mut rng, iter) {
            panic!(
                "property {name} failed (seed={:#018x}, iter={iter}): {reason}",
                rng.seed()
            );
        }
    }
}
