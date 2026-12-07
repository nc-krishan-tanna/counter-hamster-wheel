//! `ce-extract <input> <output>`: extracts plain text from one uploaded file (U8, BR5.3, NFR5.8).
//!
//! The worker spawns it with an empty environment in a fresh scratch folder holding only the
//! input; both paths must be in that folder. The address-space limit is set first, before any
//! path is looked at. The answer is one JSON line written to `<output>`:
//! `{"ok":true,"text":"..."}` or `{"ok":false,"reason":"<unreadable reason>"}`. A refused path
//! or a usage error writes nothing and exits non-zero, which the worker records as `damaged`.
//! The tool opens only its two paths and has no network code (`deny.toml`).

mod limits;
mod ooxml;
mod pdf;
mod text;
mod xlsx;

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::ExitCode;

/// The unreadable reasons (entities: `unreadable_reason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unreadable {
    Empty,
    NoText,
    PasswordProtected,
    Damaged,
    TooMuchText,
    UnsupportedType,
}

impl Unreadable {
    fn code(self) -> &'static str {
        match self {
            Unreadable::Empty => "empty",
            Unreadable::NoText => "no-text",
            Unreadable::PasswordProtected => "password-protected",
            Unreadable::Damaged => "damaged",
            Unreadable::TooMuchText => "too-much-text",
            Unreadable::UnsupportedType => "unsupported-type",
        }
    }
}

fn main() -> ExitCode {
    // NFR5.8: before anything else, so no input is ever read without the limit.
    if let Err(e) = limits::apply() {
        eprintln!("ce-extract: cannot set the address-space limit: {e}");
        return ExitCode::from(3);
    }
    let args: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let [input, output] = args.as_slice() else {
        eprintln!("usage: ce-extract <input> <output>");
        return ExitCode::from(2);
    };
    if let Err(why) = check_paths(input, output) {
        eprintln!("ce-extract: refused: {why}");
        return ExitCode::from(2);
    }
    let answer = match read_input(input).and_then(|bytes| extract(&bytes)) {
        Ok(text) => serde_json::json!({ "ok": true, "text": text }),
        Err(reason) => serde_json::json!({ "ok": false, "reason": reason.code() }),
    };
    // `create_new`: never follows or overwrites anything already at the output path.
    let written = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)
        .and_then(|mut f| writeln!(f, "{answer}"));
    match written {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("ce-extract: cannot write the answer: {e}");
            ExitCode::from(4)
        }
    }
}

/// Both paths absolute, without `.` or `..`, in the same folder; the input not a symlink.
fn check_paths(input: &Path, output: &Path) -> Result<(), &'static str> {
    for p in [input, output] {
        if !p.is_absolute()
            || p.components()
                .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        {
            return Err("paths must be absolute, without . or ..");
        }
    }
    let meta = fs::symlink_metadata(input).map_err(|_| "input missing")?;
    if meta.file_type().is_symlink() {
        return Err("input is a symlink");
    }
    let folder = |p: &Path| p.parent().and_then(|d| d.canonicalize().ok());
    match (folder(input), folder(output)) {
        (Some(a), Some(b)) if a == b => Ok(()),
        _ => Err("input and output must share the scratch folder"),
    }
}

fn read_input(input: &Path) -> Result<Vec<u8>, Unreadable> {
    let file = fs::File::open(input).map_err(|_| Unreadable::Damaged)?;
    let mut bytes = Vec::new();
    file.take(limits::MAX_INPUT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Unreadable::Damaged)?;
    if bytes.len() as u64 > limits::MAX_INPUT_BYTES {
        return Err(Unreadable::Damaged);
    }
    Ok(bytes)
}

/// The type is judged from the bytes, never the name (BR5.2).
fn extract(bytes: &[u8]) -> Result<String, Unreadable> {
    if bytes.is_empty() {
        return Err(Unreadable::Empty);
    }
    let text = if bytes.starts_with(b"%PDF-") {
        pdf::extract(bytes)?
    } else if bytes.starts_with(b"PK\x03\x04") {
        ooxml::extract(bytes)?
    } else {
        text::extract(bytes)?
    };
    text::finish(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_paths_are_refused() {
        assert!(check_paths(Path::new("input"), Path::new("/tmp/output")).is_err());
    }

    #[test]
    fn an_empty_input_is_empty() {
        assert_eq!(extract(b""), Err(Unreadable::Empty));
    }

    #[test]
    fn every_reason_has_its_code() {
        let all = [
            Unreadable::Empty,
            Unreadable::NoText,
            Unreadable::PasswordProtected,
            Unreadable::Damaged,
            Unreadable::TooMuchText,
            Unreadable::UnsupportedType,
        ];
        let codes: Vec<_> = all.iter().map(|r| r.code()).collect();
        assert_eq!(
            codes,
            [
                "empty",
                "no-text",
                "password-protected",
                "damaged",
                "too-much-text",
                "unsupported-type"
            ]
        );
    }
}
