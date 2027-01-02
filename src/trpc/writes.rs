//! Changes the interface asks for in its own words. Most only need their fields sorted out before the
//! public API takes over.

use serde_json::{Map, Value, json};

use super::shape::SERVICES;
use super::{actions, details, machine};
use crate::access::Actor;
use crate::api::Input;
use crate::error::{AppError, AppResult, bad};
use crate::files::explorer;
use crate::{App, auth, dokploy, mcp, self_backup, storage, two_factor};

pub enum Outcome {
    Done(Value),
    /// Left to the public API, with these fields.
    Pass(Map<String, Value>),
}

/// Fields that the forms of the interface send along although nothing depends on them.
const NOISE: &[&str] = &["organizationId", "userId", "authId"];

pub async fn run(
    app: &App,
    actor: &Actor,
    name: &str,
    mut input: Map<String, Value>,
) -> AppResult<Outcome> {
    let (area, action) = name.split_once('.').ok_or(AppError::NotFound)?;
    let text = |field: &str| input.get(field).and_then(Value::as_str).unwrap_or("");
    if area == "serverSecurity" {
        return Ok(Outcome::Done(
            crate::server_security::write(app, actor, action, &input).await?,
        ));
    }
    let done = match (area, action) {
        ("sensitiveAction", "ensureVerified") => true.into(),
        ("mcp", "revokeConnection") => {
            crate::mcp::revoke(app, &actor.id, text("id")).await?;
            true.into()
        }
        // As in Dokploy, deleting one's own account belongs to its cloud.
        ("user", "requestAccountDeletionCode" | "deleteAccount") => {
            return bad("This feature is only available in Dokploy Cloud");
        }
        ("ownershipTransfer", "create") => {
            crate::ownership::create(app, actor, text("email"), text("password").to_string())
                .await?
        }
        ("ownershipTransfer", "accept") => crate::ownership::accept(app, actor).await?,
        ("ownershipTransfer", "cancel") => {
            crate::ownership::cancel(app, actor).await?;
            true.into()
        }
        ("ownershipTransfer", "decline") => {
            crate::ownership::decline(app, actor).await?;
            true.into()
        }
        ("organization", "updateSignInRequirement") => {
            crate::sign_in::update(app, actor, text("requirement")).await?;
            true.into()
        }
        ("sensitiveAction", "verifyPassword") => {
            let (password, code) = (text("password").to_string(), text("totpCode").to_string());
            auth::confirm_password(app, actor, password).await?;
            if two_factor::is_on(app, actor).await? {
                two_factor::require_fresh(app, actor, &code).await?;
            }
            sqlx::query(
                "update session set sensitive_verified_at = now() at time zone 'utc' where token = $1",
            )
            .bind(&actor.token)
            .execute(&app.pool)
            .await?;
            true.into()
        }
        ("organization", "updateSensitiveActionVerification") => {
            owner_only(actor)?;
            let on = input.get("enabled") == Some(&true.into());
            sqlx::query(
                "update organization set require_sensitive_action_verification = $1 where id = $2",
            )
            .bind(on)
            .bind(&actor.org_id)
            .execute(&app.pool)
            .await?;
            json!({"success": true})
        }
        ("mcp", "updateSettings") => {
            self_backup::owner_only(actor)?;
            mcp::turn(app, input.get("enabled") == Some(&true.into())).await?;
            true.into()
        }
        ("destination", "testConnection") if text("destinationId").is_empty() => {
            details::drop_masks(&mut input);
            storage::test_typed(app, actor, &Input::new(input)).await?;
            true.into()
        }
        ("projectExportImport", _) => {
            crate::project_bundle::run(app, actor, action, &Input::new(input)).await?
        }
        ("application", "setHighAvailability" | "rebalanceHighAvailability") => {
            crate::high_availability::write(app, actor, action, &Input::new(input)).await?
        }
        ("project", "duplicate") => crate::copies::duplicate(app, actor, &input).await?,
        ("postgres" | "mysql" | "mariadb" | "mongo" | "redis" | "libsql", "saveEnvironment") => {
            super::forms::save_database_environment(app, actor, name, area, &input).await?
        }
        ("agents", _) => crate::agents::write(app, actor, action, &Input::new(input)).await?,
        ("serverCare", _) => crate::care::write(app, actor, action, &Input::new(input)).await?,
        ("sandbox", _) => crate::sandbox::write(app, actor, action, &Input::new(input)).await?,
        ("sshKey", "generate") => actions::generate_key(actor, &Input::new(input)).await?,
        ("rollback", "rollback") => actions::rollback(app, actor, &Input::new(input)).await?,
        ("previewDeployment", "create") => {
            actions::create_preview(app, actor, &Input::new(input)).await?
        }
        ("previewDeployment", "deploy") => {
            actions::deploy_preview(app, actor, &Input::new(input)).await?
        }
        // The profile and avatar forms send no password, which the public API insists on.
        ("user", "update") if text("password").is_empty() && text("currentPassword").is_empty() => {
            profile(app, actor, &Input::new(input)).await?
        }
        ("compose", "fetchSourceType") => {
            actions::fetch_source_type(app, actor, &Input::new(input)).await?
        }
        ("patch", "ensureRepo") => {
            actions::ensure_repository(app, actor, &Input::new(input)).await?
        }
        ("settings", "reloadServer") => crate::update::reload(app, actor).await?,
        ("sshKey", "create" | "update") => actions::save_key(app, actor, name, input).await?,
        ("files", _) => explorer::writes(app, actor, action, &Input::new(input)).await?,
        ("dokploy", "takeOver") => dokploy::take_over(app, actor).await?,
        ("dokploy", "start") => dokploy::start(app, actor).await?,
        ("dokploy", "remove") => dokploy::remove(app, actor).await?,
        ("license", "save") => {
            crate::license::save(app, actor, &Input::new(input).text("key")).await?
        }
        ("license", "remove") => crate::license::remove(app, actor).await?,
        ("network", "import") => machine::import_networks(app, actor, &Input::new(input)).await?,
        ("project", "completeOnboarding" | "saveOnboardingStep") => json!({"success": true}),
        _ => {
            clean(area, &mut input);
            super::forms::adapt(app, actor, name, area, &mut input).await?;
            return Ok(Outcome::Pass(input));
        }
    };
    Ok(Outcome::Done(done))
}

/// The same for the commands whose log the interface follows.
pub async fn subscription(
    app: &App,
    actor: &Actor,
    name: &str,
    mut input: Map<String, Value>,
) -> AppResult<Outcome> {
    let (area, _) = name.split_once('.').ok_or(AppError::NotFound)?;
    clean(area, &mut input);
    Ok(match name {
        "backup.restoreBackupWithLogs" => {
            Outcome::Done(super::restore::database(app, actor, name, input).await?)
        }
        "volumeBackups.restoreVolumeBackupWithLogs" => {
            Outcome::Done(super::restore::volume(app, actor, name, input).await?)
        }
        _ => Outcome::Pass(input),
    })
}

fn owner_only(actor: &Actor) -> AppResult<()> {
    if actor.role != "owner" {
        return bad("Only the owner of the organization can change this.");
    }
    Ok(())
}

fn clean(area: &str, input: &mut Map<String, Value>) {
    for field in NOISE {
        // Organizations are named by it, and a user is removed by theirs.
        let meant = (area == "organization" && *field == "organizationId")
            || (area == "user" && *field == "userId");
        if !meant {
            input.remove(*field);
        }
    }
    details::drop_masks(input);
    // The edit form names the row of the settings too, which the notification already knows.
    if area == "notification" {
        input.retain(|key, _| {
            let kind = key.strip_suffix("Id");
            kind.and_then(crate::notify::channel_name).is_none()
        });
    }
    // One form serves all kinds of services and sends the ids of the others as empty.
    if SERVICES.iter().any(|(_, t, _)| t.name == area) {
        for (_, t, _) in &SERVICES {
            if t.name != area {
                input.remove(t.id);
            }
        }
    }
}

/// A new email address is as good as a new password for whoever controls it, so it needs a
/// confirmed identity, which the interface asks for when told so.
async fn profile(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let email = match i.has("email") {
        true => Some(crate::account::clean_email(&i.text("email"))?),
        false => None,
    }
    .filter(|email| *email != actor.email.to_lowercase());
    if email.is_some() && !super::verified_lately(app, &actor.token).await? {
        return Err(AppError::Forbidden(super::VERIFY));
    }
    let image = i.has("image").then(|| i.text("image"));
    if image.as_ref().is_some_and(|image| image.len() > 2_000_000) {
        return bad("Choose a smaller picture.");
    }
    let name = |field: &str| i.has(field).then(|| i.text(field).trim().to_string());
    let (first, last) = (name("firstName"), name("lastName"));
    if [&first, &last].into_iter().flatten().any(|n| n.len() > 100) {
        return bad("That name is too long.");
    }
    let changed = sqlx::query(
        r#"update "user" set "firstName" = coalesce($1, "firstName"), "lastName" = coalesce($2, "lastName"),
             image = coalesce($3, image), email = coalesce($4, email), updated_at = now() at time zone 'utc'
           where id = $5 and not exists (select 1 from "user" where lower(email) = $4 and id <> $5)"#,
    )
    .bind(first)
    .bind(last)
    .bind(image)
    .bind(email)
    .bind(&actor.id)
    .execute(&app.pool)
    .await?;
    if changed.rows_affected() == 0 {
        return bad("Another account already uses this email address.");
    }
    Ok(true.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_service_keeps_only_its_own_id() {
        let mut input = json!({"mongoId": "m", "redisId": "m", "command": "x"})
            .as_object()
            .unwrap()
            .clone();
        clean("mongo", &mut input);
        assert_eq!(
            Value::Object(input),
            json!({"mongoId": "m", "command": "x"})
        );
    }
}
