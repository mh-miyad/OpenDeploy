//! All services, domains and backups of the organization, for the overview pages.

use serde_json::Value;
use sqlx::AssertSqlSafe;

use crate::App;
use crate::access::Actor;
use crate::error::AppResult;
use crate::overview::STATUSES;
use crate::runs::SERVICES;

const MADE: &str = r#"
    select "applicationId" as id, "createdAt" as created, icon from application
    union all select "composeId", "createdAt", icon from compose
    union all select "postgresId", "createdAt", null from postgres
    union all select "mysqlId", "createdAt", null from mysql
    union all select "mariadbId", "createdAt", null from mariadb
    union all select "mongoId", "createdAt", null from mongo
    union all select "redisId", "createdAt", null from redis
    union all select "libsqlId", "createdAt", null from libsql"#;

fn services() -> String {
    format!(
        r#"with svc as ({SERVICES}), statuses as ({STATUSES}), made as ({MADE})
           select svc.id, svc.kind as type, svc.name, svc."appName", statuses.status, made.created as "createdAt", made.icon,
             svc."serverId", s.name as "serverName", p."projectId", p.name as "projectName", e."environmentId", e.name as "environmentName",
             (select max(d."createdAt") from deployment d where d."applicationId" = svc.id or d."composeId" = svc.id) as "lastDeployAt"
           from svc join environment e on e."environmentId" = svc."environmentId" join project p on p."projectId" = e."projectId"
             join statuses on statuses.id = svc.id join made on made.id = svc.id left join server s on s."serverId" = svc."serverId"
           where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2))
           order by made.created"#
    )
}

fn domains() -> String {
    format!(
        r#"with svc as ({SERVICES})
           select d."domainId", d.host, d.path, d.port, d."customEntrypoint", d.https, d."certificateType", d."createdAt", d.enabled, d."domainType",
             svc.id as "serviceOwnerId", svc.kind as "serviceOwnerType", svc.name as "serviceName",
             p."projectId", p.name as "projectName", e."environmentId", e.name as "environmentName"
           from domain d left join preview_deployments v on v."previewDeploymentId" = d."previewDeploymentId"
             join svc on svc.id = coalesce(d."applicationId", d."composeId", v."applicationId")
             join environment e on e."environmentId" = svc."environmentId" join project p on p."projectId" = e."projectId"
           where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2))
           order by d."createdAt""#
    )
}

/// Database and volume backups together. Those without a service belong to OpenDeploy itself and are
/// shown to people who see everything.
fn plans() -> String {
    format!(
        r#"svc as ({SERVICES}), plans as (
             select 'backup' as kind, b."backupId" as id, coalesce(b.enabled, false) as enabled, b.schedule, b.database as target, b."keepLatestCount",
               b."destinationId", b."databaseType"::text as "databaseType", null as "serviceType", b."backupType"::text as "backupType", 'OpenDeploy' as fallback,
               coalesce(b."composeId", b."postgresId", b."mysqlId", b."mariadbId", b."mongoId", b."libsqlId") as owner from backup b
             union all
             select 'volumeBackup', v."volumeBackupId", coalesce(v.enabled, false), v."cronExpression", v."volumeName", v."keepLatestCount",
               v."destinationId", null, v."serviceType"::text, null, coalesce(v."serviceName", 'Unknown'),
               coalesce(v."applicationId", v."composeId", v."postgresId", v."mysqlId", v."mariadbId", v."mongoId", v."redisId", v."libsqlId") from volume_backup v),
           own as (
             select x.kind, x.id, x.enabled, x.schedule, x.target, x."keepLatestCount", x."destinationId", d.name as "destinationName",
               x."databaseType", x."serviceType", x."backupType", coalesce(svc.name, x.fallback) as "serviceName", svc.id as "serviceOwnerId",
               coalesce(svc.kind, 'web-server') as "serviceOwnerType", svc."serverId", e."projectId", svc."environmentId"
             from plans x join destination d on d."destinationId" = x."destinationId" left join svc on svc.id = x.owner
               left join environment e on e."environmentId" = svc."environmentId"
             where d."organizationId" = $1 and ($2::text[] is null or svc.id = any($2)))"#
    )
}

pub async fn run(app: &App, actor: &Actor, view: &str) -> AppResult<Option<Value>> {
    let sql = match view {
        "services" => services(),
        "domains" => domains(),
        "backups" => format!(
            r#"with {} select own.id, d."deploymentId", own.kind, d.status::text as status, d."createdAt", own."destinationId", own."destinationName",
                 own."databaseType", own."serviceType", own."backupType", own.target, d."startedAt", d."finishedAt", own."serviceName", own."serviceOwnerId",
                 own."serviceOwnerType", own."serverId", own."projectId", own."environmentId"
               from own join deployment d on own.id = case own.kind when 'backup' then d."backupId" else d."volumeBackupId" end
               order by d."createdAt" desc limit 500"#,
            plans()
        ),
        "backupSchedules" => format!(
            r#"with {} select own.*, (select jsonb_build_object('status', d.status, 'createdAt', d."createdAt") from deployment d
                 where own.id = case own.kind when 'backup' then d."backupId" else d."volumeBackupId" end order by d."createdAt" desc limit 1) as "lastRun"
               from own order by own.kind, lower(own."serviceName")"#,
            plans()
        ),
        _ => return Ok(None),
    };
    let rows: Vec<Value> =
        sqlx::query_scalar(AssertSqlSafe(format!("select to_jsonb(r) from ({sql}) r")))
            .bind(&actor.org_id)
            .bind(actor.services())
            .fetch_all(&app.pool)
            .await?;
    Ok(Some(rows.into()))
}
