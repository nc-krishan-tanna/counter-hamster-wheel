//! `ce-extract` end to end (BR5.3, NFR5.8, Q2): the real binary on the U8 fixtures, each run in
//! its own scratch folder, with an empty environment, as the worker runs it.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

const BIN: &str = env!("CARGO_BIN_EXE_ce-extract");
const MAX_TEXT_CHARS: usize = 5_000_000;
static COUNTER: AtomicUsize = AtomicUsize::new(0);

fn fixture(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../test/fixtures/u8")
        .join(name);
    fs::read(&path).unwrap_or_else(|e| panic!("fixture {name}: {e}"))
}

/// A fresh scratch folder, removed when the test ends.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!(
            "ce-extract-test-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&dir).unwrap();
        Scratch(dir.canonicalize().unwrap())
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// The tool with an empty environment, as the worker starts it. Only the coverage tool's profile
/// path is passed on (when `cargo llvm-cov` set it), so coverage counts the child's lines too.
fn tool() -> Command {
    let mut cmd = Command::new(BIN);
    cmd.env_clear();
    if let Some(profile) = std::env::var_os("LLVM_PROFILE_FILE") {
        cmd.env("LLVM_PROFILE_FILE", profile);
    }
    cmd
}

fn run(input: &Path, output: &Path) -> Output {
    tool().arg(input).arg(output).output().unwrap()
}

/// Runs the tool on `bytes` and returns its one JSON answer.
fn extract(bytes: &[u8]) -> serde_json::Value {
    let s = Scratch::new();
    let input = s.path("input");
    fs::write(&input, bytes).unwrap();
    let out = s.path("output.json");
    let result = run(&input, &out);
    assert!(result.status.success(), "exit {:?}", result.status);
    let written = fs::read_to_string(&out).unwrap();
    assert!(written.ends_with('\n'));
    assert_eq!(written.matches('\n').count(), 1, "one JSON line");
    serde_json::from_str(written.trim_end()).unwrap()
}

fn text_of(bytes: &[u8]) -> String {
    let v = extract(bytes);
    assert_eq!(v["ok"], true, "{v}");
    v["text"].as_str().unwrap().to_owned()
}

fn reason_of(bytes: &[u8]) -> String {
    let v = extract(bytes);
    assert_eq!(v["ok"], false, "{v}");
    assert!(v.get("text").is_none());
    v["reason"].as_str().unwrap().to_owned()
}

// ---------- each fixture type yields its text ----------

#[test]
fn pdf_yields_its_text() {
    let text = text_of(&fixture("sample.pdf"));
    assert!(
        text.contains("Generated fixture for U8 upload tests."),
        "{text}"
    );
    assert!(text.contains("Refunds over one hundred pounds need a second approver."));
}

#[test]
fn docx_yields_its_paragraphs_on_separate_lines() {
    let text = text_of(&fixture("sample.docx"));
    assert_eq!(
        text.trim_end(),
        "Generated fixture for U8 upload tests.\nRefunds over one hundred pounds need a second approver."
    );
}

#[test]
fn pptx_yields_every_slide_in_order() {
    let text = text_of(&fixture("sample.pptx"));
    let one = text.find("Generated slide one").expect("slide one");
    let two = text.find("Generated slide two").expect("slide two");
    assert!(one < two);
}

#[test]
fn xlsx_yields_its_cells_row_by_row() {
    let text = text_of(&fixture("sample.xlsx"));
    assert!(text.contains("Region\tOwner"), "{text}");
    assert!(text.contains("North\tGenerated team"));
}

#[test]
fn plain_text_and_markdown_yield_themselves() {
    assert_eq!(
        text_of(&fixture("sample.txt")),
        String::from_utf8(fixture("sample.txt")).unwrap()
    );
    assert_eq!(
        text_of(&fixture("sample.md")),
        String::from_utf8(fixture("sample.md")).unwrap()
    );
}

#[test]
fn a_utf8_byte_order_mark_is_dropped() {
    assert_eq!(text_of(b"\xEF\xBB\xBFGenerated text"), "Generated text");
}

// ---------- unreadable files and their reasons ----------

#[test]
fn the_empty_file_is_empty() {
    assert_eq!(reason_of(&fixture("empty.txt")), "empty");
}

#[test]
fn whitespace_only_text_has_no_text() {
    assert_eq!(reason_of(b" \n\t\n"), "no-text");
}

#[test]
fn the_scanned_pdf_has_no_text() {
    assert_eq!(reason_of(&fixture("scanned.pdf")), "no-text");
}

#[test]
fn the_password_protected_pdf_is_password_protected() {
    assert_eq!(reason_of(&fixture("password.pdf")), "password-protected");
}

#[test]
fn the_truncated_docx_is_damaged() {
    assert_eq!(reason_of(&fixture("truncated.docx")), "damaged");
}

#[test]
fn a_truncated_pdf_is_damaged() {
    let whole = fixture("sample.pdf");
    assert_eq!(reason_of(&whole[..whole.len() / 3]), "damaged");
}

#[test]
fn the_zip_bomb_is_damaged_without_exceeding_the_limits() {
    let started = std::time::Instant::now();
    assert_eq!(reason_of(&fixture("zip-bomb.docx")), "damaged");
    // Well inside the worker's 60-second kill: the 200 MB cap stopped it, not the clock.
    assert!(started.elapsed().as_secs() < 30);
}

#[test]
fn text_over_five_million_characters_is_too_much_text() {
    // Two-byte characters: the limit counts characters, not bytes.
    let over = "é".repeat(MAX_TEXT_CHARS + 1);
    assert_eq!(reason_of(over.as_bytes()), "too-much-text");
}

#[test]
fn text_of_exactly_five_million_characters_is_kept() {
    let exact = "a".repeat(MAX_TEXT_CHARS);
    assert_eq!(text_of(exact.as_bytes()).chars().count(), MAX_TEXT_CHARS);
}

#[test]
fn an_executable_is_an_unsupported_type() {
    let mut exe = b"MZ\x90\x00\x03\x00\x00\x00".to_vec();
    exe.extend_from_slice(&[0u8; 64]);
    assert_eq!(reason_of(&exe), "unsupported-type");
}

#[test]
fn a_zip_that_is_no_office_package_is_an_unsupported_type() {
    assert_eq!(
        reason_of(&zip_of(&[("notes/readme.xml", b"<a/>")])),
        "unsupported-type"
    );
}

// ---------- package limits ----------

fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    for (name, data) in entries {
        w.start_file(*name, opts).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

const WORD_MAIN: &[u8] = br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Generated</w:t></w:r></w:p></w:body></w:document>"#;

#[test]
fn a_package_entry_leaving_the_package_root_is_damaged() {
    let bytes = zip_of(&[
        ("word/document.xml", WORD_MAIN),
        ("../outside.xml", b"<a/>"),
    ]);
    assert_eq!(reason_of(&bytes), "damaged");
}

#[test]
fn a_symlinked_package_entry_is_damaged() {
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    w.start_file("word/document.xml", opts).unwrap();
    w.write_all(WORD_MAIN).unwrap();
    w.add_symlink("word/link.xml", "/etc/passwd", opts).unwrap();
    let bytes = w.finish().unwrap().into_inner();
    assert_eq!(reason_of(&bytes), "damaged");
}

#[test]
fn a_package_over_ten_thousand_entries_is_damaged() {
    let names: Vec<String> = (0..10_001)
        .map(|i| format!("word/media/e{i}.xml"))
        .collect();
    let mut entries: Vec<(&str, &[u8])> = vec![("word/document.xml", WORD_MAIN)];
    entries.extend(names.iter().map(|n| (n.as_str(), &b""[..])));
    assert_eq!(reason_of(&zip_of(&entries)), "damaged");
}

// ---------- paths and the process ----------

#[test]
fn an_output_outside_the_scratch_folder_is_refused() {
    let s = Scratch::new();
    let elsewhere = Scratch::new();
    let input = s.path("input");
    fs::write(&input, b"Generated text").unwrap();
    let out = elsewhere.path("output.json");
    assert!(!run(&input, &out).status.success());
    assert!(!out.exists());
}

#[test]
fn a_path_climbing_out_of_the_scratch_folder_is_refused() {
    let s = Scratch::new();
    fs::write(s.path("input"), b"Generated text").unwrap();
    let climbing = s.path("..").join(s.0.file_name().unwrap()).join("input");
    assert!(!run(&climbing, &s.path("output.json")).status.success());
    assert!(!s.path("output.json").exists());
}

#[cfg(unix)]
#[test]
fn a_symlinked_input_is_refused() {
    let s = Scratch::new();
    let target = Scratch::new();
    fs::write(target.path("secret"), b"Generated text").unwrap();
    std::os::unix::fs::symlink(target.path("secret"), s.path("input")).unwrap();
    assert!(!run(&s.path("input"), &s.path("output.json"))
        .status
        .success());
    assert!(!s.path("output.json").exists());
}

#[test]
fn missing_arguments_are_refused() {
    let out = tool().output().unwrap();
    assert!(!out.status.success());
}

/// The address-space limit is in force before the input is opened: the tool blocks opening a
/// FIFO until a writer arrives, and meanwhile its limits show 512 MB (Linux, where it runs).
#[cfg(target_os = "linux")]
#[test]
fn the_address_space_limit_is_set_before_the_input_is_opened() {
    let s = Scratch::new();
    let input = s.path("input");
    assert!(Command::new("mkfifo")
        .arg(&input)
        .status()
        .unwrap()
        .success());
    let mut child = tool()
        .arg(&input)
        .arg(s.path("output.json"))
        .spawn()
        .unwrap();
    let limits = format!("/proc/{}/limits", child.id());
    let mut seen = String::new();
    for _ in 0..100 {
        seen = fs::read_to_string(&limits).unwrap_or_default();
        if seen.contains("536870912") {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let line = seen
        .lines()
        .find(|l| l.starts_with("Max address space"))
        .unwrap_or_default()
        .to_owned();
    // Feed the FIFO once the tool has it open for reading; never block if it already exited.
    use std::os::unix::fs::OpenOptionsExt;
    const O_NONBLOCK: i32 = 0o4000;
    let mut fed = false;
    for _ in 0..250 {
        if child.try_wait().unwrap().is_some() {
            break;
        }
        if let Ok(mut w) = fs::OpenOptions::new()
            .write(true)
            .custom_flags(O_NONBLOCK)
            .open(&input)
        {
            w.write_all(b"Generated text").unwrap();
            fed = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(fed, "the tool never opened its input");
    assert!(child.wait().unwrap().success());
    assert!(line.contains("536870912"), "{line}");
    let v: serde_json::Value = serde_json::from_str(
        fs::read_to_string(s.path("output.json"))
            .unwrap()
            .trim_end(),
    )
    .unwrap();
    assert_eq!(v["text"], "Generated text");
}
