//! Where remembered logins are kept: one generic-password item per account in the macOS
//! Keychain. The item is the only record (no file, no config entry), so there is nothing to get
//! out of step. The item's account name is "<WebID> <issuer>", readable without unlocking it.
use serde::{Deserialize, Serialize};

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
    /// The Keychain refused access (the user clicked "Deny", or the keychain is locked).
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
