//! The paid license of a company. A key is a signed note that says who it is for and until when. It is
//! checked here without asking any server, so OpenDeploy never reports who uses it. No feature depends
//! on it: what a company buys is the right to use OpenDeploy outside the AGPL.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{NaiveDate, Utc};
use ring::signature::{ED25519, UnparsedPublicKey};
use serde_json::{Value, json};

use crate::App;
use crate::access::Actor;
use crate::error::{AppResult, bad};
use crate::self_backup::owner_only;

/// The other half of this key is with XiomTech and signs the licenses.
const MAKER: &str = "3xPuY1JqaZte55XbVYQSW8lUoGCPWDY96uiOfbJoj2k";
const PREFIX: &str = "OD1.";

#[derive(Debug, PartialEq)]
struct License {
    company: String,
    servers: Option<u64>,
    until: NaiveDate,
}

fn open(key: &str, maker: &str) -> Option<License> {
    let (note, signature) = key.strip_prefix(PREFIX)?.split_once('.')?;
    let maker = URL_SAFE_NO_PAD.decode(maker).ok()?;
    UnparsedPublicKey::new(&ED25519, maker)
        .verify(
            format!("{PREFIX}{note}").as_bytes(),
            &URL_SAFE_NO_PAD.decode(signature).ok()?,
        )
        .ok()?;
    let note: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(note).ok()?).ok()?;
    Some(License {
        company: note["company"].as_str()?.to_owned(),
        servers: note["servers"].as_u64(),
        until: note["until"].as_str()?.parse().ok()?,
    })
}

pub async fn state(app: &App) -> AppResult<Value> {
    let key: Option<String> = sqlx::query_scalar("select key from opendeploy.license")
        .fetch_optional(&app.pool)
        .await?;
    let Some(license) = key.and_then(|key| open(&key, MAKER)) else {
        return Ok(Value::Null);
    };
    Ok(json!({
        "company": license.company,
        "servers": license.servers,
        "until": license.until.to_string(),
        "ended": license.until < Utc::now().date_naive(),
    }))
}

pub async fn save(app: &App, actor: &Actor, key: &str) -> AppResult<Value> {
    owner_only(actor)?;
    let key: String = key.split_whitespace().collect();
    let Some(license) = open(&key, MAKER) else {
        return bad(
            "This is not a valid license key. Copy the whole key, from OD1 to its last letter.",
        );
    };
    if license.until < Utc::now().date_naive() {
        return bad(format!("This license ended on {}.", license.until));
    }
    sqlx::query(
        "insert into opendeploy.license (key) values ($1)
         on conflict (single) do update set key = excluded.key, added_at = now()",
    )
    .bind(&key)
    .execute(&app.pool)
    .await?;
    state(app).await
}

pub async fn remove(app: &App, actor: &Actor) -> AppResult<Value> {
    owner_only(actor)?;
    sqlx::query("delete from opendeploy.license")
        .execute(&app.pool)
        .await?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use ring::signature::{Ed25519KeyPair, KeyPair};

    use super::*;

    fn sign(pair: &Ed25519KeyPair, note: &Value) -> String {
        let text = format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(note.to_string()));
        let signature = URL_SAFE_NO_PAD.encode(pair.sign(text.as_bytes()));
        format!("{text}.{signature}")
    }

    #[test]
    fn only_keys_of_the_maker_open() {
        let pair = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        let maker = URL_SAFE_NO_PAD.encode(pair.public_key());
        let key = sign(
            &pair,
            &json!({"company": "Harbor Bags", "servers": 5, "until": "2028-01-31"}),
        );
        let license = open(&key, &maker).unwrap();
        assert_eq!(license.company, "Harbor Bags");
        assert_eq!(license.servers, Some(5));
        assert_eq!(license.until.to_string(), "2028-01-31");

        assert_eq!(open(&key, MAKER), None);
        let (note, signature) = key.rsplit_once('.').unwrap();
        let other = sign(&pair, &json!({"company": "Someone", "until": "2099-01-01"}));
        let (other_note, _) = other.rsplit_once('.').unwrap();
        assert_eq!(open(&format!("{other_note}.{signature}"), &maker), None);
        assert_eq!(open(note, &maker), None);
        assert_eq!(open("", &maker), None);
        assert_eq!(open("OD1..", &maker), None);
    }

    #[test]
    fn a_license_without_a_number_of_servers_has_no_limit() {
        let pair = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        let maker = URL_SAFE_NO_PAD.encode(pair.public_key());
        let key = sign(
            &pair,
            &json!({"company": "A", "servers": null, "until": "2028-01-31"}),
        );
        assert_eq!(open(&key, &maker).unwrap().servers, None);
    }
}
