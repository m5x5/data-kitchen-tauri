//! First-run seeding of the embedded pod, port rebasing and owner changes.
//! Rust port of backend/seed-pod.mjs (template step) and backend/rebase-pod.mjs.
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

include!(concat!(env!("OUT_DIR"), "/seed_files.rs"));

pub const OWNER_PLACEHOLDER: &str = "{{OWNER_WEBID}}";
pub const POD_NAME: &str = "me";

/// Files in which the owner WebID appears (ACLs and the local profile card).
fn holds_owner(rel: &str) -> bool {
    rel.ends_with(".acl") || rel.ends_with("profile/card$.ttl")
}

fn is_rdf(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(),
        Some("ttl" | "acl" | "n3" | "nt" | "nq" | "trig" | "jsonld" | "rdf" | "owl")
    )
}

fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension(format!(
        "{}.dk-tmp",
        path.extension().and_then(|e| e.to_str()).unwrap_or("")
    ));
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)
}

pub fn validate_owner(owner: &str) -> Result<(), String> {
    let u = url::Url::parse(owner).map_err(|e| format!("owner WebID is not a URL: {e}"))?;
    if u.scheme() != "https" {
        return Err("the owner WebID must be an https URL (sparq rejects http WebIDs)".into());
    }
    if owner.contains(['<', '>', '"', ' ', '\n']) {
        return Err("the owner WebID contains characters not allowed in an IRI".into());
    }
    Ok(())
}

/// Seed `<root>/me/` from the embedded template if it does not exist. Returns true if seeded.
pub fn seed_if_needed(root: &Path, owner: &str) -> Result<bool, String> {
    validate_owner(owner)?;
    if root.join(POD_NAME).is_dir() {
        return Ok(false);
    }
    for (rel, bytes) in SEED_FILES {
        let dest = root.join(rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
        }
        if holds_owner(rel) {
            let text = String::from_utf8_lossy(bytes).replace(OWNER_PLACEHOLDER, owner);
            write_atomic(&dest, text.as_bytes())
        } else {
            write_atomic(&dest, bytes)
        }
        .map_err(|e| format!("write {}: {e}", dest.display()))?;
    }
    Ok(true)
}

fn walk_files(dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                walk_files(&p, out)
            } else {
                out.push(p)
            }
        }
    }
}

/// Replace `from` with `to` in every RDF file under root (atomic per file). Returns files changed.
pub fn replace_in_rdf(root: &Path, from: &str, to: &str, only_owner_files: bool) -> Result<usize, String> {
    if from == to || from.is_empty() {
        return Ok(0);
    }
    let mut files = Vec::new();
    walk_files(root, &mut files);
    let mut changed = 0;
    for f in files {
        let rel = f.strip_prefix(root).unwrap_or(&f).to_string_lossy().replace('\\', "/");
        if only_owner_files && !holds_owner(&rel) {
            continue;
        }
        if !only_owner_files && !is_rdf(&f) {
            continue;
        }
        let Ok(text) = fs::read_to_string(&f) else { continue };
        if !text.contains(from) {
            continue;
        }
        write_atomic(&f, text.replace(from, to).as_bytes()).map_err(|e| format!("rewrite {}: {e}", f.display()))?;
        changed += 1;
    }
    Ok(changed)
}

/// Port change: rewrite `<old base>/` to `<new base>/` in stored RDF and remember the new base.
pub fn rebase(datadir: &Path, new_base: &str) -> Result<usize, String> {
    let base_file = datadir.join("base-url");
    let old = fs::read_to_string(&base_file).map(|s| s.trim().to_string()).unwrap_or_default();
    let mut n = 0;
    if !old.is_empty() && old != new_base {
        n = replace_in_rdf(&datadir.join("root"), &format!("{}/", old.trim_end_matches('/')), &format!("{}/", new_base.trim_end_matches('/')), false)?;
    }
    write_atomic(&base_file, new_base.as_bytes()).map_err(|e| format!("write base-url: {e}"))?;
    Ok(n)
}

/// The owner recorded at seeding time (file `owner-webid`), if any.
pub fn recorded_owner(datadir: &Path) -> Option<String> {
    fs::read_to_string(datadir.join("owner-webid")).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub fn record_owner(datadir: &Path, owner: &str) -> Result<(), String> {
    write_atomic(&datadir.join("owner-webid"), owner.as_bytes()).map_err(|e| format!("write owner-webid: {e}"))
}

/// Change the pod owner: rewrite the old WebID to the new one in ACLs and the profile card.
pub fn change_owner(datadir: &Path, new_owner: &str) -> Result<usize, String> {
    validate_owner(new_owner)?;
    let old = recorded_owner(datadir).ok_or("the pod has no recorded owner")?;
    let n = replace_in_rdf(&datadir.join("root"), &old, new_owner, true)?;
    record_owner(datadir, new_owner)?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER: &str = "https://id.example/profile/card#me";

    #[test]
    fn template_is_embedded_with_dotfiles() {
        let names: Vec<_> = SEED_FILES.iter().map(|(n, _)| *n).collect();
        assert!(names.contains(&".acl"));
        assert!(names.contains(&"me/.acl"));
        assert!(names.contains(&"me/profile/card$.ttl"));
        assert!(names.iter().any(|n| n.starts_with("me/public/")));
    }

    #[test]
    fn seeds_once_with_owner() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("root");
        assert!(seed_if_needed(&root, OWNER).unwrap());
        let acl = fs::read_to_string(root.join("me/.acl")).unwrap();
        assert!(acl.contains(OWNER) && !acl.contains(OWNER_PLACEHOLDER));
        let card = fs::read_to_string(root.join("me/profile/card$.ttl")).unwrap();
        assert!(card.contains(OWNER));
        // binary files are copied byte for byte
        let (_, jpeg) = SEED_FILES.iter().find(|(n, _)| n.ends_with("test.jpeg")).unwrap();
        assert_eq!(&fs::read(root.join("me/public/test.jpeg")).unwrap(), jpeg);
        // idempotent: a second call leaves user data alone
        fs::write(root.join("me/public/mine.txt"), "x").unwrap();
        assert!(!seed_if_needed(&root, OWNER).unwrap());
        assert!(root.join("me/public/mine.txt").exists());
        // no placeholder left anywhere
        let mut files = Vec::new();
        walk_files(&root, &mut files);
        for f in files {
            if let Ok(t) = fs::read_to_string(&f) {
                assert!(!t.contains(OWNER_PLACEHOLDER), "{}", f.display());
            }
        }
    }

    #[test]
    fn rejects_http_owner() {
        let d = tempfile::tempdir().unwrap();
        assert!(seed_if_needed(&d.path().join("root"), "http://x/card#me").is_err());
        assert!(validate_owner("https://x/card#me> . <evil").is_err());
    }

    #[test]
    fn rebases_on_port_change() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("root/me");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.ttl"), "<http://127.0.0.1:1111/me/x> <p> <http://127.0.0.1:11112/other>.").unwrap();
        fs::write(root.join("b.txt"), "http://127.0.0.1:1111/me/x").unwrap();
        assert_eq!(rebase(d.path(), "http://127.0.0.1:1111").unwrap(), 0); // first run: just records
        assert_eq!(rebase(d.path(), "http://127.0.0.1:2222").unwrap(), 1);
        let a = fs::read_to_string(root.join("a.ttl")).unwrap();
        assert_eq!(a, "<http://127.0.0.1:2222/me/x> <p> <http://127.0.0.1:11112/other>.");
        assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "http://127.0.0.1:1111/me/x"); // not RDF
        assert_eq!(fs::read_to_string(d.path().join("base-url")).unwrap(), "http://127.0.0.1:2222");
    }

    #[test]
    fn changes_owner() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("root");
        seed_if_needed(&root, OWNER).unwrap();
        record_owner(d.path(), OWNER).unwrap();
        let new = "https://new.example/card#i";
        assert!(change_owner(d.path(), new).unwrap() >= 3);
        assert!(fs::read_to_string(root.join("me/.acl")).unwrap().contains(new));
        assert!(!fs::read_to_string(root.join("me/.acl")).unwrap().contains(OWNER));
        assert_eq!(recorded_owner(d.path()).unwrap(), new);
    }
}
