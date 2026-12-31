//! What an organization asks of its members' sign-in: nothing, two-factor or a passkey. Unlike
//! Dokploy, an API key is no way around it.

use serde_json::{Value, json};
use sqlx::Row;

use crate::App;
use crate::access::Actor;
use crate::error::{AppError, AppResult, bad};

pub const TWO_FACTOR_REQUIRED: &str = "TWO_FACTOR_REQUIRED";
pub const PASSKEY_REQUIRED: &str = "PASSKEY_REQUIRED";

struct Facts {
    two_factor: bool,
    password: bool,
    passkey: bool,
    /// How the session was started. `None` also for API keys.
    method: Option<String>,
    by_key: bool,
}

fn decide(requirement: &str, f: &Facts) -> Option<&'static str> {
    match requirement {
        "two_factor" => (!f.two_factor && f.password).then_some(TWO_FACTOR_REQUIRED),
        // A key has no sign-in of its own, so its owner must at least hold a passkey.
        "passkey" if f.by_key => (!f.passkey).then_some(PASSKEY_REQUIRED),
        "passkey" => (f.method.as_deref() != Some("passkey")).then_some(PASSKEY_REQUIRED),
        _ => None,
    }
}

async fn facts(app: &App, user: &str, token: &str) -> AppResult<Facts> {
    let row = sqlx::query(
        r#"select coalesce(u.two_factor_enabled, false),
             exists (select 1 from account a where a.user_id = u.id and a.provider_id = 'credential' and a.password is not null),
             exists (select 1 from passkey p where p.user_id = u.id),
             (select auth_method from session where token = $2 and user_id = u.id)
           from "user" u where u.id = $1"#,
    )
    .bind(user)
    .bind(token)
    .fetch_one(&app.pool)
    .await?;
    Ok(Facts {
        two_factor: row.get(0),
        password: row.get(1),
        passkey: row.get(2),
        method: row.get(3),
        by_key: token.is_empty(),
    })
}

async fn requirement(app: &App, org: &str) -> AppResult<String> {
    Ok(
        sqlx::query_scalar("select sign_in_requirement from organization where id = $1")
            .bind(org)
            .fetch_optional(&app.pool)
            .await?
            .unwrap_or_else(|| "none".into()),
    )
}

/// Why `user` may not use `org` with this session; an empty token stands for an API key.
pub async fn block(
    app: &App,
    user: &str,
    org: &str,
    token: &str,
) -> AppResult<Option<&'static str>> {
    let wanted = requirement(app, org).await?;
    if wanted == "none" {
        return Ok(None);
    }
    Ok(decide(&wanted, &facts(app, user, token).await?))
}

/// For an organization named in the input, which need not be the active one.
pub async fn check_other(app: &App, actor: &Actor, org: &str) -> AppResult<()> {
    let member: bool = sqlx::query_scalar(
        "select exists (select 1 from member where organization_id = $1 and user_id = $2)",
    )
    .bind(org)
    .bind(&actor.id)
    .fetch_one(&app.pool)
    .await?;
    if !member {
        return Ok(());
    }
    match block(app, &actor.id, org, &actor.token).await? {
        Some(PASSKEY_REQUIRED) => Err(AppError::Forbidden(
            "That organization requires signing in with a passkey. Switch to it to continue.",
        )),
        Some(_) => Err(AppError::Forbidden(
            "That organization requires two-factor authentication. Switch to it to set it up.",
        )),
        None => Ok(()),
    }
}

/// What a member who is held back may still call, to meet the requirement or to leave.
pub fn open_while_blocked(name: &str) -> bool {
    matches!(
        name,
        "user.get"
            | "user.getPermissions"
            | "user.listPasskeys"
            | "user.signInRequirementStatus"
            | "organization.all"
            | "organization.active"
            | "organization.setDefault"
    ) || name.starts_with("sensitiveAction.")
}

/// Someone who holds only the password must not add their own passkey to a protected account.
fn may_change(required: bool, method: Option<&str>, two_factor: bool, passkey: bool) -> bool {
    !required || matches!(method, Some("passkey" | "password_2fa")) || (!two_factor && !passkey)
}

pub async fn can_change_factors(app: &App, actor: &Actor) -> AppResult<bool> {
    let required = !organizations_requiring(app, &actor.id, "passkey")
        .await?
        .is_empty();
    let f = facts(app, &actor.id, &actor.token).await?;
    Ok(may_change(
        required,
        f.method.as_deref(),
        f.two_factor,
        f.passkey,
    ))
}

async fn organizations_requiring(app: &App, user: &str, wanted: &str) -> AppResult<Vec<Value>> {
    let rows = sqlx::query(
        "select o.id, o.name from member m join organization o on o.id = m.organization_id
         where m.user_id = $1 and o.sign_in_requirement = $2 order by o.name",
    )
    .bind(user)
    .bind(wanted)
    .fetch_all(&app.pool)
    .await?;
    Ok(rows
        .iter()
        .map(|r| json!({"id": r.get::<String, _>(0), "name": r.get::<String, _>(1)}))
        .collect())
}

pub async fn organizations(app: &App, actor: &Actor) -> AppResult<Value> {
    Ok(json!({
        "twoFactor": organizations_requiring(app, &actor.id, "two_factor").await?,
        "passkey": organizations_requiring(app, &actor.id, "passkey").await?,
    }))
}

pub async fn status(app: &App, actor: &Actor) -> AppResult<Value> {
    let name: String = sqlx::query_scalar("select name from organization where id = $1")
        .bind(&actor.org_id)
        .fetch_one(&app.pool)
        .await?;
    let f = facts(app, &actor.id, &actor.token).await?;
    Ok(json!({
        "block": actor.block,
        "organization": {"id": actor.org_id, "name": name},
        "userId": actor.id,
        "twoFactorEnabled": f.two_factor,
        "hasPassword": f.password,
        "hasPasskey": f.passkey,
        "canChangeSignInFactors": can_change_factors(app, actor).await?,
        "enforceSSO": false,
        "ssoProviderId": Value::Null,
    }))
}

pub async fn update(app: &App, actor: &Actor, wanted: &str) -> AppResult<()> {
    if actor.role != "owner" || !actor.is_admin() {
        return Err(AppError::Forbidden(
            "Only the organization owner can change this setting",
        ));
    }
    if !matches!(wanted, "none" | "two_factor" | "passkey") {
        return bad("The requirement must be none, two_factor or passkey.");
    }
    // The owner must already meet the new requirement, or they would lock themselves out.
    match decide(wanted, &facts(app, &actor.id, &actor.token).await?) {
        Some(TWO_FACTOR_REQUIRED) => {
            return bad("Enable two-factor authentication on your account first.");
        }
        Some(_) => return bad("Sign in with a passkey first."),
        None => {}
    }
    sqlx::query("update organization set sign_in_requirement = $1 where id = $2")
        .bind(wanted)
        .bind(&actor.org_id)
        .execute(&app.pool)
        .await?;
    Ok(())
}

pub async fn compliance(app: &App, actor: &Actor) -> AppResult<Value> {
    if !actor.is_admin() {
        return Err(AppError::Forbidden("Only owners and admins can see this."));
    }
    let rows = sqlx::query(
        r#"select u.id, u.email, coalesce(u.two_factor_enabled, false),
             exists (select 1 from account a where a.user_id = u.id and a.provider_id = 'credential' and a.password is not null),
             exists (select 1 from passkey p where p.user_id = u.id),
             (select count(*) from apikey k where k.reference_id = u.id and coalesce(k.enabled, true)
                and (k.expires_at is null or k.expires_at > now() at time zone 'utc')
                and case when k.metadata is json object then k.metadata::jsonb ->> 'organizationId' end = $1)
           from member m join "user" u on u.id = m.user_id where m.organization_id = $1
           order by m.created_at"#,
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    let members = rows.iter().map(|r| {
        let (two_factor, password, passkey): (bool, bool, bool) = (r.get(2), r.get(3), r.get(4));
        json!({
            "userId": r.get::<String, _>(0),
            "email": r.get::<String, _>(1),
            "hasPasswordAccount": password,
            "hasPassword": password,
            "hasPasskey": passkey,
            "hasOrgSso": false,
            "twoFactorEnabled": two_factor,
            "meetsTwoFactor": two_factor || !password,
            "meetsPasskey": passkey,
            "apiKeysCount": r.get::<i64, _>(5),
        })
    });
    Ok(Value::Array(members.collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(two_factor: bool, passkey: bool, method: Option<&str>, by_key: bool) -> Facts {
        Facts {
            two_factor,
            password: true,
            passkey,
            method: method.map(Into::into),
            by_key,
        }
    }

    #[test]
    fn a_requirement_holds_back_sessions_and_keys() {
        for by_key in [false, true] {
            assert_eq!(decide("none", &facts(false, false, None, by_key)), None);
            assert_eq!(
                decide("two_factor", &facts(false, true, None, by_key)),
                Some(TWO_FACTOR_REQUIRED)
            );
            assert_eq!(
                decide("two_factor", &facts(true, false, None, by_key)),
                None
            );
        }
        assert_eq!(
            decide("passkey", &facts(true, true, Some("password_2fa"), false)),
            Some(PASSKEY_REQUIRED)
        );
        assert_eq!(
            decide("passkey", &facts(false, true, Some("passkey"), false)),
            None
        );
        assert_eq!(
            decide("passkey", &facts(true, false, None, true)),
            Some(PASSKEY_REQUIRED)
        );
        assert_eq!(decide("passkey", &facts(false, true, None, true)), None);
    }

    #[test]
    fn a_password_alone_cannot_add_a_passkey() {
        assert!(!may_change(true, None, true, false));
        assert!(!may_change(true, None, false, true));
        assert!(may_change(true, None, false, false));
        assert!(may_change(true, Some("password_2fa"), true, true));
        assert!(may_change(false, None, true, true));
    }

    #[test]
    fn a_blocked_member_reaches_only_the_way_out() {
        assert!(open_while_blocked("user.signInRequirementStatus"));
        assert!(open_while_blocked("sensitiveAction.verifyPassword"));
        for name in [
            "project.all",
            "user.createApiKey",
            "organization.updateSignInRequirement",
        ] {
            assert!(!open_while_blocked(name), "{name}");
        }
    }
}
