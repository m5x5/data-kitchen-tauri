# The embedded pod server

The app starts its own Solid server, `sparq-lws-core` from
[sparq-org/sparq](https://github.com/sparq-org/sparq) (MIT OR Apache-2.0), as a Tauri sidecar. The
binary is not in this repository. Put it here before `pnpm tauri dev`, `pnpm tauri build` or
`cargo test`:

    src-tauri/binaries/sparq-lws-core-aarch64-apple-darwin

Build it in a sparq checkout. The flag keeps the paths of your machine out of the binary:

```sh
RUSTFLAGS="--remap-path-prefix=$HOME=~" cargo build --release -p sparq-lws-core
cp target/release/sparq-lws-core <this repo>/src-tauri/binaries/sparq-lws-core-aarch64-apple-darwin
```

**You can't build the same server from public code yet.** The app needs these additions, and they are
not published. A server built from sparq's main branch lacks them, and the app has not been tested with it:

- several login providers in `SOLID_SERVER_TRUSTED_ISSUER` (separated by commas)
- `SOLID_SERVER_EXTRA_CA_FILE` (only used by the tests)
- `SOLID_SERVER_BLOB_DIR` and `SOLID_SERVER_IMPORT_CSS_DIR`

Built and tested: macOS on Apple silicon, and Linux on x86_64. The Linux one is cross-built on the Mac for glibc 2.31:

```sh
rustup target add x86_64-unknown-linux-gnu
RUSTFLAGS="--remap-path-prefix=$HOME=/build" cargo zigbuild --locked --release -p sparq-lws-core --bin sparq-lws-core --target x86_64-unknown-linux-gnu.2.31
```

CI (`.github/workflows/linux.yml`) takes it from the draft release "build-inputs", as well as the licence texts
(`scripts/licenses.py LICENSES-linux.txt <sparq checkout> annotate-widget`). Both are pinned by SHA-256 in the workflow. When
`pnpm-lock.yaml` or `Cargo.lock` changes, make the licence texts again and update `LICENSES_SHA256` and `LICENSES_FOR`.

`make-test-tls.sh` creates the certificates for the test login provider on first use.
