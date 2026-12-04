# Tech Stack Decisions — U8 ingestion framework

U8 adds the project's first Rust code (the extraction tool), an S3 client, and an object store container for local and self-hosted installs. Everything else is already in the project. Answers are in `nfr-requirements-questions.md` (summary confirmed).

| ID | Decision | Rationale |
|---|---|---|
| NFR11.1 | Tests first, 80% line coverage, CI blocks the merge. TypeScript: Vitest with real PostgreSQL through testcontainers, plus a MinIO testcontainer for object-store tests. Rust: `cargo test`, with coverage measured by `cargo-llvm-cov` against the same 80% floor; `rustfmt --check` and `clippy -D warnings` in CI | Team practice (NFR11), applied to both languages (team.md Testing Posture, Code Style) |
| NFR12.2 | TypeScript in `api` (routes, scheduler timer, internal routes, removal jobs on its job runner) and `worker` (sync and push-setup handlers, connector calls, the upload job); Fastify, Kysely under `withOrganisation`, pg-boss (C3, `schedule: false`), zod for request and job schemas, prom-client | Same as U1 to U7; proven libraries already in use |
| NFR12.3 | Text extraction is a Rust command-line tool, `ce-extract`, in `worker/extract/`, built in a Rust stage of the worker image and run by the worker as a child process per file: input path in, JSON (text or an unreadable reason) out. Crates: `lopdf` with `pdf-extract` for PDF; `zip` and `quick-xml` for Word and PowerPoint (OOXML); `calamine` for Excel; plain UTF-8 reading for text and Markdown. The tool enforces its own memory limit (`rlimit`) and the package limits; the worker kills it after 60 seconds (Q2, security NFR5.8) | The team's choice (Q2). A separate process isolates parser crashes and memory from the worker; Rust gives memory safety for parsing hostile files |
| NFR12.4 | The object store is reached through the S3 API with `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` behind a small `ObjectStore` interface (put, get, delete, presign, list by prefix). Local and self-hosted: a MinIO-compatible container in Compose. Hosted: Supabase Storage through its S3 endpoint (Q4) | One client for MinIO, Supabase Storage and any other S3-compatible service; no single-cloud dependency (NFR12) |
| NFR12.5 | `POST /uploads` uses `@fastify/multipart` (streaming) and `file-type` to detect the type from the bytes | Proven libraries; streaming keeps memory flat for 25 MB files |
| NFR12.6 | Connector registry: a workspace package `@ce/connectors` holding the contract types, the zod schemas behind the start-up check, the registry list, the `test-fixture` connector and the generated contract documentation (BR1.1 to BR1.3). Used by `api` and `worker` | One definition for the check, the docs and the types |
| NFR15.1 | Hosted objects are stored in the same EU Supabase project as the database | Data location (NFR15) |

## Alternatives considered

- **Apache Tika container for extraction**: rejected by the team (Q2); about 500 MB of Java in every install.
- **Node extraction libraries (`unpdf`, `officeparser`)**: rejected by the team (Q2) in favour of Rust. They would have needed no new toolchain.
- **External secret manager**: rejected (Q1); a new dependency for self-hosters when U4's sealing already exists.
- **Storing files in PostgreSQL**: rejected in functional design (Q8).

## Risks

- **MinIO licensing and images.** MinIO's community edition is AGPL-3.0, and its free published images have become less dependable. The `ObjectStore` interface only needs the S3 API, so the Compose container can be MinIO or another S3-compatible server (for example Garage or SeaweedFS). The final pick is made in U8's infrastructure design.
- **First Rust in the project.** The worker image needs a Rust build stage and CI a Rust toolchain. `ce-extract` is kept small and standalone so the rest of the team can review it.

## Sources

- `nfr-requirements-questions.md` Q1 to Q4.
- `aidlc/spaces/default/memory/team.md` Testing Posture, Code Style; `aidlc/spaces/default/memory/project.md` (use proven libraries).
- `inception/requirements-analysis/requirements.md` NFR11, NFR12, NFR15.
