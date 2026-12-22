include!("src/commands.rs");
use std::{env, fs, path::Path};

/// Embeds resources/seed-template/ (including dotfiles such as .acl) into the binary as a
/// generated table, so seeding never depends on bundle resource globbing.
fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) {
    let mut entries: Vec<_> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
    entries.sort();
    for p in entries {
        if p.is_dir() {
            walk(&p, base, out);
        } else {
            let rel = p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            out.push(format!("    ({:?}, include_bytes!({:?})),", rel, p.canonicalize().unwrap().to_string_lossy()));
        }
    }
}

fn main() {
    // Web tabs as Tauri child webviews (src/web/child.rs): always on Windows and Linux, on macOS only for tests.
    println!("cargo:rustc-check-cfg=cfg(child_webview)");
    if env::var_os("CARGO_FEATURE_WEB_CHILD").is_some() || env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        println!("cargo:rustc-cfg=child_webview");
    }
    let seed = Path::new("resources/seed-template");
    println!("cargo:rerun-if-changed=resources/seed-template");
    let mut lines = Vec::new();
    walk(seed, seed, &mut lines);
    let code = format!("pub static SEED_FILES: &[(&str, &[u8])] = &[\n{}\n];\n", lines.join("\n"));
    fs::write(Path::new(&env::var("OUT_DIR").unwrap()).join("seed_files.rs"), code).unwrap();
    // Which features the frontend in ../dist was built without (BUILD_OFF in src/features/registry.ts),
    // kept in the binary for scripts/package-release.sh. "unknown" when there is no frontend build.
    println!("cargo:rerun-if-changed=../dist");
    let off = fs::read_dir("../dist/assets")
        .ok()
        .and_then(|d| {
            d.filter_map(|e| e.ok())
                .filter(|e| e.path().extension().is_some_and(|x| x == "js"))
                .find_map(|e| {
                    let text = fs::read_to_string(e.path()).ok()?;
                    let at = text.find("dk-build-off-features=[")? + "dk-build-off-features=[".len();
                    let end = text[at..].find(']')?;
                    Some(text[at..at + end].to_string())
                })
        })
        .unwrap_or_else(|| "unknown".into());
    println!("cargo:rustc-env=DK_FRONTEND_OFF={off}");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)))
        .expect("tauri build")
}
