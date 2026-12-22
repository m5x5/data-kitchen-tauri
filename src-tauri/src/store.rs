//! JSON documents of the app (config.json = settings and bookmarks, state.json = tabs and
//! recent pages) in the app config dir. Writes are atomic (temp file + rename); a corrupt file
//! is moved aside as <name>.corrupt-<time> instead of being lost or crashing the app.
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

pub const DOCS: &[&str] = &["config", "state", "media"];
pub const MAX_DOC_BYTES: usize = 4 * 1024 * 1024;

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Store { dir: dir.into() }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn path(&self, name: &str) -> Result<PathBuf, String> {
        if !DOCS.contains(&name) {
            return Err(format!("unknown document {name:?}"));
        }
        Ok(self.dir.join(format!("{name}.json")))
    }

    /// Read a document; Null if missing. A file that does not parse is quarantined.
    pub fn read(&self, name: &str) -> Result<Value, String> {
        let p = self.path(name)?;
        let text = match fs::read_to_string(&p) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
            Err(e) => return Err(format!("read {}: {e}", p.display())),
        };
        match serde_json::from_str(&text) {
            Ok(v) => Ok(v),
            Err(_) => {
                let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
                let _ = fs::rename(&p, p.with_extension(format!("json.corrupt-{ts}")));
                Ok(Value::Null)
            }
        }
    }

    pub fn write(&self, name: &str, value: &Value) -> Result<(), String> {
        let p = self.path(name)?;
        let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
        if text.len() > MAX_DOC_BYTES {
            return Err(format!("{name} is too large ({} bytes)", text.len()));
        }
        fs::create_dir_all(&self.dir).map_err(|e| format!("create {}: {e}", self.dir.display()))?;
        let tmp = p.with_extension("json.tmp");
        fs::write(&tmp, text).map_err(|e| format!("write {}: {e}", tmp.display()))?;
        fs::rename(&tmp, &p).map_err(|e| format!("rename {}: {e}", p.display()))
    }
}

/// Pod settings as stored in config.json ("pod" object), with defaults.
#[derive(Debug, Clone, PartialEq)]
pub struct PodConfig {
    pub autostart: bool,
    pub preferred_port: u16,
    pub owner_web_id: String,
    pub trusted_issuers: Vec<String>,
    pub ssrf_allow_ipv4: String,
}

/// Neutral defaults (same as src/core/config.ts): no owner yet (".invalid" never resolves), the public
/// providers as trusted issuers, no extra SSRF exceptions.
pub const DEFAULT_OWNER: &str = "https://owner.invalid/profile/card#me";
pub const DEFAULT_ISSUERS: &[&str] = &[
    "https://solidcommunity.net/",
    "https://solidweb.org/",
    "https://solidweb.me/",
    "https://login.inrupt.com/",
    "https://teamid.live/",
    "https://datapod.igrant.io/",
    "https://idp.use.id/",
];
pub const DEFAULT_SSRF_ALLOW: &str = "";
pub const DEFAULT_POD_PORT: u16 = 47392;

impl Default for PodConfig {
    fn default() -> Self {
        PodConfig {
            autostart: true,
            preferred_port: DEFAULT_POD_PORT,
            owner_web_id: DEFAULT_OWNER.into(),
            trusted_issuers: DEFAULT_ISSUERS.iter().map(|s| s.to_string()).collect(),
            ssrf_allow_ipv4: DEFAULT_SSRF_ALLOW.into(),
        }
    }
}

impl PodConfig {
    pub fn from_config(cfg: &Value) -> Self {
        let d = PodConfig::default();
        let p = &cfg["pod"];
        let issuers: Vec<String> = p["trustedIssuers"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
            .unwrap_or_default();
        let owner = p["ownerWebId"].as_str().map(str::trim).filter(|s| s.starts_with("https://")).map(String::from);
        PodConfig {
            autostart: p["autostart"].as_bool().unwrap_or(d.autostart),
            preferred_port: p["preferredPort"].as_u64().filter(|n| *n > 1024 && *n < 65536).map(|n| n as u16).unwrap_or(d.preferred_port),
            owner_web_id: owner.unwrap_or(d.owner_web_id),
            trusted_issuers: if issuers.is_empty() { d.trusted_issuers } else { issuers },
            ssrf_allow_ipv4: p["ssrfAllowIpv4"].as_str().map(String::from).unwrap_or(d.ssrf_allow_ipv4),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn roundtrip_and_missing() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::new(d.path().join("cfg"));
        assert_eq!(s.read("config").unwrap(), Value::Null);
        let v = json!({"home": "https://x/", "bookmarks": [{"id": "a", "uri": "https://a/"}]});
        s.write("config", &v).unwrap();
        assert_eq!(s.read("config").unwrap(), v);
        assert_eq!(Store::new(d.path().join("cfg")).read("config").unwrap(), v);
        assert!(!d.path().join("cfg/config.json.tmp").exists());
    }

    #[test]
    fn rejects_unknown_names() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::new(d.path());
        assert!(s.read("../etc/passwd").is_err());
        assert!(s.write("other", &json!({})).is_err());
    }

    #[test]
    fn quarantines_corrupt_files() {
        let d = tempfile::tempdir().unwrap();
        let s = Store::new(d.path());
        fs::write(d.path().join("state.json"), "{not json").unwrap();
        assert_eq!(s.read("state").unwrap(), Value::Null);
        assert!(!d.path().join("state.json").exists());
        assert!(fs::read_dir(d.path()).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("state.json.corrupt-")));
    }

    #[test]
    fn pod_config_defaults_and_values() {
        assert_eq!(PodConfig::from_config(&Value::Null), PodConfig::default());
        let c = PodConfig::from_config(&json!({"pod": {"autostart": false, "preferredPort": 50001, "ownerWebId": "https://o/card#me", "trustedIssuers": ["https://i/", " "]}}));
        assert!(!c.autostart);
        assert_eq!(c.preferred_port, 50001);
        assert_eq!(c.owner_web_id, "https://o/card#me");
        assert_eq!(c.trusted_issuers, vec!["https://i/".to_string()]);
        let c = PodConfig::from_config(&json!({"pod": {"preferredPort": 80, "ownerWebId": "http://insecure/#me", "trustedIssuers": []}}));
        assert_eq!(c.preferred_port, DEFAULT_POD_PORT);
        assert_eq!(c.owner_web_id, DEFAULT_OWNER);
        assert_eq!(c.trusted_issuers.len(), DEFAULT_ISSUERS.len());
    }
}
