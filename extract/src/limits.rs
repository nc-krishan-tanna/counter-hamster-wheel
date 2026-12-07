//! The tool's own limits (security design, Uploads and extraction; BR5.3, NFR5.8). The worker
//! kills the process after 60 seconds; everything else is enforced here.

/// Address space, set with `setrlimit` before any path is looked at or opened.
pub const ADDRESS_SPACE_BYTES: u64 = 512 * 1024 * 1024;
/// The largest input read; uploads are refused above 25 MB before they get here.
pub const MAX_INPUT_BYTES: u64 = 25 * 1024 * 1024;
/// Bytes inflated from one package, all entries together.
pub const MAX_UNCOMPRESSED_BYTES: u64 = 200 * 1024 * 1024;
/// Entries in one package.
pub const MAX_PACKAGE_ENTRIES: usize = 10_000;
/// The most text one document may carry (BR1.2, BR5.3).
pub const MAX_TEXT_CHARS: usize = 5_000_000;

/// Sets the address-space limit, soft and hard, so the tool cannot raise it again.
pub fn apply() -> std::io::Result<()> {
    rlimit::setrlimit(
        rlimit::Resource::AS,
        ADDRESS_SPACE_BYTES,
        ADDRESS_SPACE_BYTES,
    )
}
