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

Only macOS on Apple silicon has been built and tested.

`make-test-tls.sh` creates the certificates for the test login provider on first use.
