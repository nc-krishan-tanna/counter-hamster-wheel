//! PDF (NFR12.3): `lopdf` reads the document, tells an encrypted one apart and gets the text
//! (with its bound on each page's decompressed content). A document it cannot read is `damaged`;
//! one that needs a password is `password-protected`. A scanned page has no text (no OCR in this
//! release).

use crate::Unreadable;

pub fn extract(bytes: &[u8]) -> Result<String, Unreadable> {
    let doc = match lopdf::Document::load_mem(bytes) {
        Ok(doc) => doc,
        Err(_) if names_a_security_handler(bytes) => return Err(Unreadable::PasswordProtected),
        Err(_) => return Err(Unreadable::Damaged),
    };
    if doc.is_encrypted() || doc.trailer.get(b"Encrypt").is_ok() {
        return Err(Unreadable::PasswordProtected);
    }
    let page_map = doc.get_pages();
    if page_map.is_empty() || page_map.values().any(|&id| !contents_present(&doc, id)) {
        return Err(Unreadable::Damaged);
    }
    let pages: Vec<u32> = page_map.into_keys().collect();
    // A panic inside the parser on a malformed file is a damaged file, not a crash. Unwind-safe
    // in practice: after a panic `doc` is dropped unread.
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| doc.extract_text(&pages))) {
        Ok(Ok(text)) => Ok(text),
        _ => Err(Unreadable::Damaged),
    }
}

/// Every content stream a page names is in the file. lopdf rebuilds a truncated file's object
/// table and then reads a missing stream as no text; that is a damaged file, not a scanned one.
fn contents_present(doc: &lopdf::Document, page: lopdf::ObjectId) -> bool {
    let Ok(dict) = doc.get_dictionary(page) else {
        return false;
    };
    match dict.get(b"Contents") {
        Err(_) => true, // a page with no content stream at all is a blank page
        Ok(lopdf::Object::Reference(id)) => doc.get_object(*id).is_ok(),
        Ok(lopdf::Object::Array(items)) => items.iter().all(|o| match o {
            lopdf::Object::Reference(id) => doc.get_object(*id).is_ok(),
            _ => true,
        }),
        Ok(_) => true,
    }
}

/// A trailer naming `/Encrypt` when the document will not load at all.
fn names_a_security_handler(bytes: &[u8]) -> bool {
    let tail = &bytes[bytes.len().saturating_sub(4096)..];
    tail.windows(8).any(|w| w == b"/Encrypt")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn garbage_after_the_signature_is_damaged() {
        assert_eq!(
            extract(b"%PDF-1.4\nnot really a pdf"),
            Err(Unreadable::Damaged)
        );
    }

    #[test]
    fn a_broken_trailer_naming_encrypt_is_password_protected() {
        assert_eq!(
            extract(b"%PDF-1.4\ntrailer << /Encrypt 5 0 R >>"),
            Err(Unreadable::PasswordProtected)
        );
    }
}
