//! Excel workbooks with `calamine`, after the package checks in `ooxml.rs`: every sheet, one
//! line per row, cells separated by tabs.

use std::io::Cursor;

use calamine::{Reader, Xlsx};

use crate::text::Sink;
use crate::Unreadable;

pub fn extract(bytes: &[u8]) -> Result<String, Unreadable> {
    let mut book: Xlsx<_> = Xlsx::new(Cursor::new(bytes)).map_err(|_| Unreadable::Damaged)?;
    let mut sink = Sink::default();
    for (_, range) in book.worksheets() {
        for row in range.rows() {
            let line: Vec<String> = row.iter().map(|cell| cell.to_string()).collect();
            sink.push(line.join("\t").trim_end_matches('\t'))?;
            sink.push("\n")?;
        }
        sink.push("\n")?;
    }
    Ok(sink.into_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_broken_workbook_is_damaged() {
        assert_eq!(extract(b"PK\x03\x04 broken"), Err(Unreadable::Damaged));
    }
}
