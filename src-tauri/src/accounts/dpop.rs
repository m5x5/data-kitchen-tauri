//! DPoP proofs (RFC 9449): ES256 JWTs bound to one method and URL, and to the access token.
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

pub struct DpopKey {
    pair: EcdsaKeyPair,
    rng: SystemRandom,
}

/// The `htu` claim: the request URL without query and fragment.
pub fn htu(u: &url::Url) -> String {
    let mut u = u.clone();
    u.set_query(None);
    u.set_fragment(None);
    u.into()
}

pub fn random_id(rng: &SystemRandom) -> Result<String, String> {
    let mut b = [0u8; 18];
    rng.fill(&mut b).map_err(|_| "no random numbers available")?;
    Ok(B64.encode(b))
}

impl DpopKey {
    /// A fresh key pair. It lives in memory only and is never written or handed out.
    pub fn generate() -> Result<Self, String> {
        let rng = SystemRandom::new();
        let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).map_err(|_| "cannot create a DPoP key")?;
        let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, doc.as_ref(), &rng).map_err(|_| "cannot load the DPoP key")?;
        Ok(DpopKey { pair, rng })
    }

    pub fn public_jwk(&self) -> Value {
        // Uncompressed point: 0x04 || x (32 bytes) || y (32 bytes).
        let p = self.pair.public_key().as_ref();
        json!({"kty": "EC", "crv": "P-256", "x": B64.encode(&p[1..33]), "y": B64.encode(&p[33..65])})
    }

    #[cfg(test)]
    pub fn public_point(&self) -> Vec<u8> {
        self.pair.public_key().as_ref().to_vec()
    }

    pub fn proof(&self, method: &str, url: &url::Url, access_token: Option<&str>, nonce: Option<&str>) -> Result<String, String> {
        let header = json!({"alg": "ES256", "typ": "dpop+jwt", "jwk": self.public_jwk()});
        let iat = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs();
        let mut claims = json!({"htm": method, "htu": htu(url), "jti": random_id(&self.rng)?, "iat": iat});
        if let Some(t) = access_token {
            claims["ath"] = json!(B64.encode(ring::digest::digest(&ring::digest::SHA256, t.as_bytes())));
        }
        if let Some(n) = nonce {
            claims["nonce"] = json!(n);
        }
        let input = format!("{}.{}", B64.encode(header.to_string()), B64.encode(claims.to_string()));
        let sig = self.pair.sign(&self.rng, input.as_bytes()).map_err(|_| "cannot sign the DPoP proof")?;
        Ok(format!("{input}.{}", B64.encode(sig.as_ref())))
    }
}
