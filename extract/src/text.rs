//! Plain text and Markdown, and the checks every extracted text passes (BR5.2, BR5.3).

use crate::limits::MAX_TEXT_CHARS;
use crate::Unreadable;

/// A `.txt` or `.md` upload: valid UTF-8 without NUL bytes, its byte order mark dropped.
pub fn extract(bytes: &[u8]) -> Result<String, Unreadable> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| Unreadable::UnsupportedType)?;
    if text.contains('\0') {
        return Err(Unreadable::UnsupportedType);
    }
    Ok(text.to_owned())
}

/// No readable text is `no-text`; more than 5,000,000 characters is `too-much-text`.
pub fn finish(text: String) -> Result<String, Unreadable> {
    if text.trim().is_empty() {
        return Err(Unreadable::NoText);
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(Unreadable::TooMuchText);
    }
    Ok(text)
}

/// Collects text and stops as soon as it passes the character limit, so a huge document never
/// builds a huge string.
#[derive(Default)]
pub struct Sink {
    text: String,
    chars: usize,
}

impl Sink {
    pub fn push(&mut self, s: &str) -> Result<(), Unreadable> {
        self.chars += s.chars().count();
        if self.chars > MAX_TEXT_CHARS {
            return Err(Unreadable::TooMuchText);
        }
        self.text.push_str(s);
        Ok(())
    }

    pub fn into_string(self) -> String {
        self.text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_utf8_is_an_unsupported_type() {
        assert_eq!(extract(b"\xff\xfe\x00"), Err(Unreadable::UnsupportedType));
    }

    #[test]
    fn nul_bytes_are_an_unsupported_type() {
        assert_eq!(extract(b"text\0more"), Err(Unreadable::UnsupportedType));
    }

    #[test]
    fn finish_refuses_blank_text_and_too_much_text() {
        assert_eq!(finish(" \n ".into()), Err(Unreadable::NoText));
        assert_eq!(
            finish("a".repeat(MAX_TEXT_CHARS + 1)),
            Err(Unreadable::TooMuchText)
        );
        assert_eq!(finish("Generated".into()), Ok("Generated".into()));
    }

    #[test]
    fn the_sink_stops_past_the_limit() {
        let mut sink = Sink::default();
        assert!(sink.push(&"a".repeat(MAX_TEXT_CHARS)).is_ok());
        assert_eq!(sink.push("b"), Err(Unreadable::TooMuchText));
    }
}
