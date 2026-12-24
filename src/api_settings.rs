//! Settings lists for the API: the same rows as the settings pages, as JSON.
//! Credential columns the pages only ever show masked (passwords, tokens, keys) are left out.

use axum::Json;
use axum::extract::State;
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;

use crate::App;
use crate::access::Actor;
use crate::error::{AppError, AppResult};
use crate::runs::SERVICES;

const NO_ACCESS: &str =
    "You do not have access to this. An owner or admin of the organization can give it to you.";

fn require_admin(actor: &Actor) -> AppResult<()> {
    if actor.is_admin() {
        Ok(())
    } else {
        Err(AppError::Forbidden(NO_ACCESS))
    }
}

fn require_right(actor: &Actor, right: &str) -> AppResult<()> {
    if actor.may(right) {
        Ok(())
    } else {
        Err(AppError::Forbidden(NO_ACCESS))
    }
}

pub async fn list_sessions(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    let items: Value = sqlx::query_scalar(AssertSqlSafe(
        r#"select coalesce(jsonb_agg(to_jsonb(x) order by "createdAt" desc), '[]') from (
             select s.id, u.id as "userId", u.email, u."firstName", u."lastName", s.ip_address as "ipAddress",
               s.user_agent as "userAgent", s.created_at as "createdAt", s.expires_at as "expiresAt",
               (s.token = $4) as "isCurrent"
             from session s join "user" u on u.id = s.user_id
               join member m on m.user_id = u.id and m.organization_id = $1
             where s.expires_at > now() at time zone 'utc' and (u.id = $2 or $3)) x"#
            .to_string(),
    ))
    .bind(&actor.org_id)
    .bind(&actor.id)
    .bind(actor.role == "owner")
    .bind(&actor.token)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_users(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select m.id as id, u.id as "userId", u."firstName" as name, u."firstName", u."lastName",
               u.email, m.role, u.two_factor_enabled as "twoFactorEnabled", m.created_at as "createdAt"
             from member m join "user" u on u.id = m.user_id
             where m.organization_id = $1 order by m.role = 'owner' desc, m.created_at) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_tags(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select "tagId" as id, name, coalesce(color, '') as color from tag
             where "organizationId" = $1 order by lower(name)) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_ssh_keys(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_right(&actor, "ssh_keys")?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select "sshKeyId" as id, name, "publicKey", "createdAt" from opendeploy.shared_ssh_keys
             where "organizationId" = $1 order by "createdAt" desc) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_git_accounts(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_right(&actor, "git")?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select g."gitProviderId" as "providerId",
               coalesce(a."githubId", b."gitlabId", c."giteaId", d."bitbucketId") as id,
               g.name, g."userId", coalesce(g."sharedWithOrganization", false) as shared,
               g."providerType"::text as kind,
               case g."providerType"::text
                 when 'github' then 'GitHub' when 'gitlab' then 'GitLab'
                 when 'gitea' then 'Gitea' else 'Bitbucket' end as "kindName",
               case g."providerType"::text
                 when 'github' then rtrim(coalesce(a."githubUrl", ''), '/')
                 when 'gitlab' then rtrim(coalesce(b."gitlabUrl", ''), '/')
                 when 'gitea' then rtrim(coalesce(c."giteaUrl", ''), '/')
                 else 'https://bitbucket.org' end as url,
               case g."providerType"::text
                 when 'github' then coalesce(a."githubPrivateKey", '') <> ''
                   and coalesce(a."githubInstallationId"::text, '') <> ''
                 when 'bitbucket' then coalesce(d."apiToken", '') <> ''
                   or coalesce(d."appPassword", '') <> ''
                 else coalesce(b."access_token", c."access_token", '') <> '' end as ready,
               g."createdAt"
             from git_provider g left join github a on a."gitProviderId" = g."gitProviderId"
               left join gitlab b on b."gitProviderId" = g."gitProviderId"
               left join gitea c on c."gitProviderId" = g."gitProviderId"
               left join bitbucket d on d."gitProviderId" = g."gitProviderId"
             where g."organizationId" = $1 and ($2 or g."userId" = $3 or g."sharedWithOrganization")
               and g."providerType"::text in ('github', 'gitlab', 'gitea', 'bitbucket')
               and coalesce(a."githubId", b."gitlabId", c."giteaId", d."bitbucketId") is not null
             order by g."createdAt" desc) r"#,
    )
    .bind(&actor.org_id)
    .bind(actor.is_admin())
    .bind(&actor.id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_registries(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select "registryId" as id, "registryName" as name, "registryUrl" as url, username,
               coalesce("imagePrefix", '') as prefix
             from registry where "organizationId" = $1 order by "registryName") r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_certificates(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select c."certificateId" as id, c.name, c."serverId",
               coalesce(s.name, 'This server') as "serverName", c."certificateData"
             from certificate c left join server s on s."serverId" = c."serverId"
             where c."organizationId" = $1 order by c.name) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_dns_providers(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select "dnsProviderId" as id, name, "providerType"::text as kind,
               case "providerType"::text
                 when 'cloudflare' then 'Cloudflare' when 'route53' then 'AWS Route 53'
                 when 'porkbun' then 'Porkbun' when 'infomaniak' then 'Infomaniak'
                 else 'OVH' end as "kindName",
               coalesce(config::jsonb, '{}'::jsonb)
                 - 'apiToken' - 'secretAccessKey' - 'secretApiKey' - 'applicationSecret' - 'consumerKey' as config
             from dns_provider where "organizationId" = $1 order by name) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_storage(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select "destinationId" as id, name, provider, endpoint, region, bucket, "accessKey", "additionalFlags"
             from destination where "organizationId" = $1 order by name) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_notifications(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select n."notificationId" as id, n.name, n."notificationType"::text as kind,
               case n."notificationType"::text
                 when 'email' then 'Email (SMTP)' when 'telegram' then 'Telegram'
                 when 'discord' then 'Discord' when 'slack' then 'Slack'
                 when 'teams' then 'Microsoft Teams' when 'mattermost' then 'Mattermost'
                 when 'lark' then 'Lark' when 'gotify' then 'Gotify'
                 when 'ntfy' then 'ntfy' when 'pushover' then 'Pushover'
                 when 'resend' then 'Resend' when 'custom' then 'Custom webhook'
                 else n."notificationType"::text end as label,
               coalesce(n."appDeploy", false) as "appDeploy",
               coalesce(n."appBuildError", false) as "appBuildError",
               coalesce(n."databaseBackup", false) as "databaseBackup",
               coalesce(n."dokployBackup", false) as "dokployBackup",
               coalesce(n."volumeBackup", false) as "volumeBackup",
               coalesce(n."serverThreshold", false) as "serverThreshold",
               coalesce(n."dockerCleanup", false) as "dockerCleanup",
               coalesce(n."dokployRestart", false) as "dokployRestart",
               n."createdAt"
             from notification n where n."organizationId" = $1 order by n.name) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_vaults(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select "vaultProviderId" as id, name, "providerType"::text as kind,
               case "providerType"::text
                 when 'hashicorp' then 'HashiCorp Vault' when 'infisical' then 'Infisical'
                 when 'aws' then 'AWS Secrets Manager' when 'aws-parameter-store' then 'AWS Parameter Store'
                 when 'doppler' then 'Doppler' when 'azure' then 'Azure Key Vault'
                 when 'scaleway' then 'Scaleway Secret Manager' else 'Phase' end as "kindName",
               coalesce(config::jsonb, '{}'::jsonb)
                 - 'token' - 'clientSecret' - 'secretAccessKey' - 'serviceToken' - 'secretKey' as config,
               assignments
             from vault_provider where "organizationId" = $1 order by name) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_ai_assistants(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select "aiId" as id, name, "apiUrl" as url, model, "isEnabled" as enabled
             from ai where "organizationId" = $1 order by name) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_telemetry(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    require_admin(&actor)?;
    let items: Value = sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(to_jsonb(r)), '[]') from (
             select "telemetryProviderId" as id, name, "providerType"::text as kind, signals, enabled
             from "telemetryProvider" where "organizationId" = $1 order by name) r"#,
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_backups(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    let sql = format!(
        r#"with svc as ({SERVICES})
           select '/backups/' || b."backupId" as path,
                  svc.name || coalesce(' / ' || b."serviceName", '') as service,
                  b."databaseType"::text || ' ' || b.database as what,
                  b.schedule, coalesce(b.enabled, false) as enabled, d.name as "destinationName",
                  coalesce((select status::text from deployment r where r."backupId" = b."backupId" order by r."createdAt" desc limit 1), '') as "lastStatus"
             from backup b join destination d on d."destinationId" = b."destinationId"
             join svc on svc.id = coalesce(b."composeId", b."postgresId", b."mysqlId", b."mariadbId", b."mongoId", b."libsqlId")
             where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2))
           union all
           select '/volume-backups/' || v."volumeBackupId" as path, svc.name as service,
                  'volume ' || v."volumeName" as what, v."cronExpression" as schedule,
                  coalesce(v.enabled, false) as enabled, d.name as "destinationName",
                  coalesce((select status::text from deployment r where r."volumeBackupId" = v."volumeBackupId" order by r."createdAt" desc limit 1), '') as "lastStatus"
             from volume_backup v join destination d on d."destinationId" = v."destinationId"
             join svc on svc.id = coalesce(v."applicationId", v."composeId", v."postgresId", v."mysqlId", v."mariadbId", v."mongoId", v."redisId", v."libsqlId")
             where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2))
           order by 2, 3"#
    );
    let items: Value = sqlx::query_scalar(AssertSqlSafe(format!(
        "select coalesce(jsonb_agg(to_jsonb(r)), '[]') from ({sql}) r"
    )))
    .bind(&actor.org_id)
    .bind(actor.services())
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}

pub async fn list_schedules(State(app): State<App>, actor: Actor) -> AppResult<Json<Value>> {
    let sql = format!(
        r#"with svc as ({SERVICES})
           select s."scheduleId" as id, s.name, s."cronExpression", coalesce(s.timezone, '') as timezone, s.enabled,
                  coalesce(svc.name || coalesce(' / ' || s."serviceName", ''), r.name, 'This server') as "runsIn",
                  coalesce((select status::text from deployment d where d."scheduleId" = s."scheduleId" order by d."createdAt" desc limit 1), '') as "lastStatus"
           from schedule s left join svc on svc.id = coalesce(s."applicationId", s."composeId")
           left join server r on r."serverId" = s."serverId"
           where coalesce(svc."organizationId", r."organizationId", s."organizationId") = $1 and ($2::text[] is null or svc.id = any($2)) order by s.name"#
    );
    let items: Value = sqlx::query_scalar(AssertSqlSafe(format!(
        "select coalesce(jsonb_agg(to_jsonb(r)), '[]') from ({sql}) r"
    )))
    .bind(&actor.org_id)
    .bind(actor.services())
    .fetch_one(&app.pool)
    .await?;
    Ok(Json(json!({"items": items})))
}
