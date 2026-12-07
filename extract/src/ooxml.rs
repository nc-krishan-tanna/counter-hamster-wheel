//! Office packages (OOXML): Word and PowerPoint text with `zip` and `quick-xml`; Excel through
//! `xlsx.rs`. Every package is checked first (BR5.3, NFR5.8): at most 10,000 entries, no entry
//! leaving the package root, no symlinked entry, and at most 200 MB inflated in all. Inflated
//! bytes are counted as they are read, so a header that lies about sizes is still stopped.

use std::cell::Cell;
use std::io::{BufReader, Cursor, Read};
use std::rc::Rc;

use quick_xml::events::Event;
use zip::ZipArchive;

use crate::limits::{MAX_PACKAGE_ENTRIES, MAX_UNCOMPRESSED_BYTES};
use crate::text::Sink;
use crate::Unreadable;

type Package<'a> = ZipArchive<Cursor<&'a [u8]>>;

pub fn extract(bytes: &[u8]) -> Result<String, Unreadable> {
    let mut package = ZipArchive::new(Cursor::new(bytes)).map_err(|_| Unreadable::Damaged)?;
    check(&mut package)?;
    let has = |name: &str| package.index_for_name(name).is_some();
    let budget = Budget::new(MAX_UNCOMPRESSED_BYTES);
    if has("word/document.xml") {
        let mut sink = Sink::default();
        read_part(&mut package, "word/document.xml", &budget, &mut sink)?;
        Ok(sink.into_string())
    } else if has("ppt/presentation.xml") {
        slides(&mut package, &budget)
    } else if has("xl/workbook.xml") {
        crate::xlsx::extract(bytes)
    } else {
        Err(Unreadable::UnsupportedType)
    }
}

/// The package checks, from the central directory, before any entry is inflated.
fn check(package: &mut Package) -> Result<(), Unreadable> {
    if package.len() > MAX_PACKAGE_ENTRIES {
        return Err(Unreadable::Damaged);
    }
    let mut declared: u64 = 0;
    for i in 0..package.len() {
        let entry = package.by_index_raw(i).map_err(|_| Unreadable::Damaged)?;
        if entry.enclosed_name().is_none() || entry.is_symlink() {
            return Err(Unreadable::Damaged);
        }
        declared = declared.saturating_add(entry.size());
    }
    if declared > MAX_UNCOMPRESSED_BYTES {
        return Err(Unreadable::Damaged);
    }
    Ok(())
}

/// PowerPoint: every `ppt/slides/slideN.xml`, in slide-number order, a blank line between.
fn slides(package: &mut Package, budget: &Budget) -> Result<String, Unreadable> {
    let mut numbered: Vec<(u32, String)> = package
        .file_names()
        .filter_map(|name| {
            let name = name.ok()?;
            let n = name
                .strip_prefix("ppt/slides/slide")?
                .strip_suffix(".xml")?
                .parse()
                .ok()?;
            Some((n, name.to_string()))
        })
        .collect();
    numbered.sort();
    let mut sink = Sink::default();
    for (_, name) in numbered {
        read_part(package, &name, budget, &mut sink)?;
        sink.push("\n")?;
    }
    Ok(sink.into_string())
}

/// Streams one XML part: text of `t` elements; a line per paragraph `p`; `tab` and `br` too.
fn read_part(
    package: &mut Package,
    name: &str,
    budget: &Budget,
    sink: &mut Sink,
) -> Result<(), Unreadable> {
    let entry = package.by_name(name).map_err(|_| Unreadable::Damaged)?;
    let mut reader = quick_xml::Reader::from_reader(BufReader::new(budget.wrap(entry)));
    let mut buf = Vec::new();
    let mut in_text = false;
    loop {
        let event = reader
            .read_event_into(&mut buf)
            .map_err(|_| Unreadable::Damaged)?;
        match event {
            Event::Start(e) if e.local_name().as_ref() == "t" => in_text = true,
            Event::End(e) => match e.local_name().as_ref() {
                "t" => in_text = false,
                "p" => sink.push("\n")?,
                _ => {}
            },
            Event::Empty(e) => match e.local_name().as_ref() {
                "tab" => sink.push("\t")?,
                "br" => sink.push("\n")?,
                _ => {}
            },
            Event::Text(t) if in_text => sink.push(&t.xml10_content())?,
            Event::GeneralRef(r) if in_text => {
                let resolved = match r.resolve_char_ref().map_err(|_| Unreadable::Damaged)? {
                    Some(c) => c.to_string(),
                    None => {
                        let name = r.xml10_content();
                        quick_xml::escape::resolve_predefined_entity(&name)
                            .ok_or(Unreadable::Damaged)?
                            .to_owned()
                    }
                };
                sink.push(&resolved)?;
            }
            Event::Eof => return Ok(()),
            _ => {}
        }
        buf.clear();
    }
}

/// Inflated bytes left for the whole package, shared by every entry read from it.
struct Budget(Rc<Cell<u64>>);

impl Budget {
    fn new(bytes: u64) -> Self {
        Budget(Rc::new(Cell::new(bytes)))
    }
    fn wrap<R: Read>(&self, inner: R) -> Counted<R> {
        Counted {
            inner,
            left: Rc::clone(&self.0),
        }
    }
}

struct Counted<R> {
    inner: R,
    left: Rc<Cell<u64>>,
}

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        let left = self.left.get();
        if n as u64 > left {
            return Err(std::io::Error::other("package inflates past its limit"));
        }
        self.left.set(left - n as u64);
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_budget_refuses_reads_past_it() {
        let budget = Budget::new(4);
        let mut r = budget.wrap(&b"12345678"[..]);
        let mut buf = [0u8; 8];
        assert!(r.read(&mut buf).is_err());
    }

    #[test]
    fn the_budget_is_shared_by_every_entry() {
        let budget = Budget::new(6);
        let mut buf = [0u8; 4];
        assert_eq!(budget.wrap(&b"1234"[..]).read(&mut buf).unwrap(), 4);
        assert!(budget.wrap(&b"5678"[..]).read(&mut buf).is_err());
    }

    #[test]
    fn not_a_zip_is_damaged() {
        assert_eq!(extract(b"PK\x03\x04 broken"), Err(Unreadable::Damaged));
    }
}
