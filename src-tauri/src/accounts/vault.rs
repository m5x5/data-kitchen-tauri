//! Where remembered logins are kept: one generic-password item per account in the macOS
//! Keychain, or one item in the Secret Service of a Linux desktop (GNOME Keyring, KWallet, KeePassXC).
//! There is no other place: without a Secret Service nothing is remembered. The item is the only record (no file, no config entry), so there is nothing to get
//! out of step. The item's account name is "<WebID> <issuer>", readable without unlocking it.
use serde::{Deserialize, Serialize};
#[cfg(target_os = "linux")]
use std::collections::HashMap;

pub const SERVICE: &str = "dev.mpeters.datakitchen.logins";

/// Keychain service name. With an own data dir (tests, second profiles) it is a separate one, so
/// such a run can never see, change or delete the real app's logins.
pub fn service_name(data_dir: Option<&std::ffi::OsStr>) -> String {
    use sha2::Digest;
    match data_dir.filter(|d| !d.is_empty()) {
        None => SERVICE.into(),
        Some(d) => {
            let h = sha2::Sha256::digest(d.as_encoded_bytes());
            format!("{SERVICE}.{}", h[..6].iter().map(|b| format!("{b:02x}")).collect::<String>())
        }
    }
}

/// A remembered login. Deliberately not `Debug`: it holds the credential's secret.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub client_id: String,
    pub secret: String,
    pub web_id: String,
    pub issuer: String,
    pub token_endpoint: String,
    /// The credential's own URL at the provider; DELETE revokes it.
    pub resource: String,
    pub email: String,
    /// Pods the provider or the WebID's own server reported.
    pub pods: Vec<String>,
    /// Pods elsewhere that the user allowed in a system dialog.
    #[serde(default)]
    pub added_pods: Vec<String>,
    pub created_at: u64,
}

impl Record {
    pub fn key(&self) -> String {
        format!("{} {}", self.web_id, self.issuer)
    }
}

pub enum Entry {
    Open(Record),
    /// The Keychain or keyring refused access (the user clicked "Deny", or it is locked).
    Locked { web_id: String, issuer: String },
}

pub trait Vault: Send + Sync {
    fn load(&self) -> Result<Vec<Entry>, String>;
    fn put(&self, r: &Record) -> Result<(), String>;
    fn delete(&self, key: &str) -> Result<(), String>;
}

#[cfg(target_os = "macos")]
pub struct Keychain {
    pub service: String,
}

#[cfg(target_os = "macos")]
const NOT_FOUND: i32 = -25300; // errSecItemNotFound

#[cfg(target_os = "macos")]
impl Vault for Keychain {
    fn load(&self) -> Result<Vec<Entry>, String> {
        use security_framework::item::{ItemClass, ItemSearchOptions, Limit};
        let found = ItemSearchOptions::new().class(ItemClass::generic_password()).service(&self.service).load_attributes(true).limit(Limit::All).search();
        let found = match found {
            Ok(f) => f,
            Err(e) if e.code() == NOT_FOUND => return Ok(vec![]),
            Err(e) => return Err(format!("Keychain: {e}")),
        };
        let mut out = vec![];
        for key in found.iter().filter_map(|r| r.simplify_dict()?.remove("acct")) {
            let record = security_framework::passwords::get_generic_password(&self.service, &key).ok().and_then(|b| serde_json::from_slice::<Record>(&b).ok());
            out.push(match record {
                Some(r) => Entry::Open(r),
                None => {
                    let (web_id, issuer) = key.split_once(' ').unwrap_or((&key, ""));
                    Entry::Locked { web_id: web_id.into(), issuer: issuer.into() }
                }
            });
        }
        Ok(out)
    }

    fn put(&self, r: &Record) -> Result<(), String> {
        let json = serde_json::to_vec(r).map_err(|e| e.to_string())?;
        security_framework::passwords::set_generic_password(&self.service, &r.key(), &json).map_err(|e| format!("Keychain: {e}"))
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        match security_framework::passwords::delete_generic_password(&self.service, key) {
            Err(e) if e.code() != NOT_FOUND => Err(format!("Keychain: {e}")),
            _ => Ok(()),
        }
    }
}

/// The store of this system.
#[cfg(target_os = "macos")]
pub fn system(service: String) -> Box<dyn Vault> {
    Box::new(Keychain { service })
}
#[cfg(target_os = "linux")]
pub fn system(service: String) -> Box<dyn Vault> {
    Box::new(SecretService { service })
}

#[cfg(target_os = "linux")]
pub struct SecretService {
    pub service: String,
}

#[cfg(target_os = "linux")]
const NO_SERVICE: &str = "No keyring answers on this computer (Secret Service, for example GNOME Keyring or KWallet), so logins cannot be remembered";

#[cfg(target_os = "linux")]
impl SecretService {
    /// On a thread of its own: the D-Bus library waits in a runtime, which must not sit inside the app's.
    fn with<T: Send>(&self, f: impl FnOnce(&secret_service::blocking::SecretService) -> Result<T, String> + Send) -> Result<T, String> {
        use secret_service::{blocking::SecretService as Service, EncryptionType};
        std::thread::scope(|s| {
            s.spawn(|| f(&Service::connect(EncryptionType::Dh).map_err(|e| format!("{NO_SERVICE}. ({e})"))?)).join().map_err(|_| NO_SERVICE.to_string())?
        })
    }
}

#[cfg(target_os = "linux")]
impl Vault for SecretService {
    fn load(&self) -> Result<Vec<Entry>, String> {
        self.with(|ss| {
            let found = ss.search_items(HashMap::from([("service", self.service.as_str())])).map_err(|e| format!("Keyring: {e}"))?;
            let mut out = vec![];
            for item in found.unlocked.iter().chain(&found.locked) {
                let Some(key) = item.get_attributes().ok().and_then(|mut a| a.remove("account")) else { continue };
                // Unlocking shows the question of the desktop, once per keyring.
                let open = !item.is_locked().unwrap_or(true) || item.unlock().is_ok() && !item.is_locked().unwrap_or(true);
                let record = open.then(|| item.get_secret().ok()).flatten().and_then(|b| serde_json::from_slice::<Record>(&b).ok());
                out.push(match record {
                    Some(r) => Entry::Open(r),
                    None => {
                        let (web_id, issuer) = key.split_once(' ').unwrap_or((&key, ""));
                        Entry::Locked { web_id: web_id.into(), issuer: issuer.into() }
                    }
                });
            }
            Ok(out)
        })
    }

    fn put(&self, r: &Record) -> Result<(), String> {
        let json = serde_json::to_vec(r).map_err(|e| e.to_string())?;
        let key = r.key();
        self.with(|ss| {
            // Only the keyring that lasts: the "session" one ends with the desktop session.
            let c = ss.get_default_collection().map_err(|e| format!("The keyring of this computer is not set up, so logins cannot be remembered. ({e})"))?;
            if c.is_locked().map_err(|e| format!("Keyring: {e}"))? {
                c.unlock().map_err(|e| format!("The keyring stayed locked, so the login is not remembered. ({e})"))?;
            }
            let label = format!("Data Kitchen login for {}", r.web_id);
            c.create_item(&label, HashMap::from([("service", self.service.as_str()), ("account", key.as_str())]), &json, true, "application/json").map_err(|e| format!("Keyring: {e}"))?;
            Ok(())
        })
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        self.with(|ss| {
            let found = ss.search_items(HashMap::from([("service", self.service.as_str()), ("account", key)])).map_err(|e| format!("Keyring: {e}"))?;
            for item in found.unlocked.iter().chain(&found.locked) {
                if item.is_locked().unwrap_or(true) {
                    item.unlock().map_err(|e| format!("Keyring: {e}"))?;
                }
                item.delete().map_err(|e| format!("Keyring: {e}"))?;
            }
            Ok(())
        })
    }
}
