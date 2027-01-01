//! Single settings, with what the forms that change them show around them.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use futures_util::future::join_all;
use serde_json::{Map, Value, json};

use super::machine::{list, public, text};
use super::reads::{add_owners, check_owner, of_organization, place_in_project};
use super::shape::{self, Table, find, only, pick};
use crate::access::Actor;
use crate::api::{self, Input};
use crate::error::AppResult;
use crate::util::quote;
use crate::{App, compose, exec, servers, swarm};

/// The tables whose rows belong to a service, or for plans to a server.
fn owned(name: &str) -> Option<&'static Table> {
    Some(match name {
        "mounts.one" => &shape::MOUNT,
        "port.one" => &shape::PORT,
        "redirects.one" => &shape::REDIRECT,
        "security.one" => &shape::SECURITY,
        "domain.one" => &shape::DOMAIN,
        "backup.one" => &shape::BACKUP,
        "volumeBackups.one" => &shape::VOLUME_BACKUP,
        "schedule.one" => &shape::SCHEDULE,
        _ => return None,
    })
}

pub async fn run(app: &App, actor: &Actor, name: &str, i: &Input) -> AppResult<Option<Value>> {
    if let Some(t) = owned(name) {
        return one_of(app, actor, t, &i.text(t.id)).await.map(Some);
    }
    Ok(Some(match name {
        "mounts.readFileContent" => file_on_disk(app, actor, &i.text("mountId")).await?,
        "domain.byApplicationId" | "domain.byComposeId" => {
            let t = match name {
                "domain.byApplicationId" => &shape::APPLICATION,
                _ => &shape::COMPOSE,
            };
            let id = i.text(t.id);
            swarm::load(app, actor, t.name, &id).await?;
            let mut rows = find(app, &shape::DOMAIN, t.id, &[id]).await?;
            shape::one(app, &mut rows, t.name, t.id, t).await?;
            shape::trim(&mut rows, t.name, &[t.id, "name", "appName", "serverId"]);
            rows.into()
        }
        "compose.getConvertedCompose" => {
            let mut result = public(app, actor, name, i, &["composeId"]).await?;
            result["file"].take()
        }
        "compose.loadMountsByService" => container_mounts(app, actor, i).await?,
        "backup.listBackupFiles" => super::restore::list(app, actor, name, i).await?,
        "backup.listBackupFilesByBackupId" => super::restore::stored(app, actor, name, i).await?,
        "destination.all" => {
            api::allow(actor, name, "", i)?;
            storages(app, actor).await?.into()
        }
        "destination.one" => {
            let id = i.text("destinationId");
            api::allow(actor, name, &id, i)?;
            let mut rows = storages(app, actor).await?;
            rows.retain(|d| d["destinationId"] == id.as_str());
            only(rows)?
        }
        "ai.getAll" | "ai.one" => {
            api::allow(actor, name, "", i)?;
            let mut rows = of_organization(app, actor, &shape::AI).await?;
            if name == "ai.getAll" {
                return Ok(Some(rows.into()));
            }
            rows.retain(|a| a["aiId"] == i.text("aiId").as_str());
            only(rows)?
        }
        "github.githubProviders"
        | "gitlab.gitlabProviders"
        | "gitea.giteaProviders"
        | "bitbucket.bitbucketProviders" => {
            let (table, key, shown) = git_host(name);
            let rows = public(app, actor, name, i, &[]).await?;
            let ids = shape::ids(rows.as_array().map_or(&[], Vec::as_slice), key);
            let mut rows = find(app, table, key, &ids).await?;
            shape::one(
                app,
                &mut rows,
                "gitProvider",
                "gitProviderId",
                &shape::GIT_PROVIDER,
            )
            .await?;
            rows.iter().map(|r| pick(r, shown)).collect()
        }
        "github.one" | "gitlab.one" | "gitea.one" | "bitbucket.one" => {
            let (table, key, _) = git_host(name);
            // Refuses providers the caller may not see.
            public(app, actor, name, i, &[key]).await?;
            let mut rows = find(app, table, key, &[i.text(key)]).await?;
            shape::one(
                app,
                &mut rows,
                "gitProvider",
                "gitProviderId",
                &shape::GIT_PROVIDER,
            )
            .await?;
            only(rows)?
        }
        "telemetryProvider.availableTypes" => {
            let kinds = public(app, actor, name, i, &[]).await?;
            list(&kinds, |k| {
                let mut kind = k.clone();
                for field in kind["credentialFields"]
                    .as_array_mut()
                    .into_iter()
                    .flatten()
                {
                    let kind = match (field["secret"] == true, text(&field["key"])) {
                        (true, _) => "password",
                        (_, "endpoint") => "url",
                        _ => "text",
                    };
                    field["type"] = kind.into();
                }
                kind
            })
        }
        "telemetryProvider.serverStatus" => agents(app, actor, name, i).await?,
        _ => return Ok(None),
    }))
}

/// The table of a Git host, its key, and what the list of its accounts shows.
fn git_host(name: &str) -> (&'static Table, &'static str, &'static [&'static str]) {
    match name.split('.').next() {
        Some("github") => (
            &shape::GITHUB,
            "githubId",
            &["githubId", "githubUrl", "gitProvider"],
        ),
        Some("gitlab") => (
            &shape::GITLAB,
            "gitlabId",
            &["gitlabId", "gitlabUrl", "gitProvider"],
        ),
        Some("gitea") => (&shape::GITEA, "giteaId", &["giteaId", "gitProvider"]),
        _ => (
            &shape::BITBUCKET,
            "bitbucketId",
            &["bitbucketId", "gitProvider"],
        ),
    }
}

async fn one_of(app: &App, actor: &Actor, t: &'static Table, id: &str) -> AppResult<Value> {
    let mut rows = find(app, t, t.id, &[id.to_string()]).await?;
    check_owner(app, actor, rows.first().unwrap_or(&Value::Null)).await?;
    add_owners(app, &mut rows).await?;
    if rows.iter().any(|r| r.get("destinationId").is_some()) {
        shape::one(
            app,
            &mut rows,
            "destination",
            "destinationId",
            &shape::DESTINATION,
        )
        .await?;
    }
    if t.name == "schedule" {
        shape::one(app, &mut rows, "server", "serverId", &shape::SERVER).await?;
    }
    let mut row = only(rows)?;
    for (_, service, _) in &shape::SERVICES {
        let Some(owner) = row.get_mut(service.name).filter(|o| o.is_object()) else {
            continue;
        };
        let environment: String = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            r#"select "environmentId" from "{}" where "{}" = $1"#,
            service.name, service.id
        )))
        .bind(owner[service.id].as_str())
        .fetch_one(&app.pool)
        .await?;
        owner["environmentId"] = environment.into();
        place_in_project(app, std::slice::from_mut(owner)).await?;
    }
    Ok(row)
}

/// What a file mount holds on the server now. People also change such files there by hand.
async fn file_on_disk(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    let mounts = find(app, &shape::MOUNT, "mountId", &[id.to_string()]).await?;
    let mount = only(mounts)?;
    let service = check_owner(app, actor, &mount).await?;
    let (Some(s), true) = (service, mount["type"] == "file") else {
        return Ok(Value::Null);
    };
    let (_, target) = servers::reach(app, actor, s.server_id()).await?;
    let (folder, file) = (
        quote(&format!("{}/files", s.dir()?)),
        quote(&s.file_path(&mount)?),
    );
    let out = target
        .root(&format!(
            r#"base=$(realpath {folder} 2>/dev/null) && real=$(realpath {file} 2>/dev/null) || exit 0
case "$real" in "$base"/*) [ -f "$real" ] && [ "$(wc -c < "$real")" -le 2000000 ] && echo found && base64 "$real" ;; esac
true"#
        ))
        .await?
        .ok()?;
    let Some(content) = out.strip_prefix("found\n") else {
        return Ok(Value::Null);
    };
    let bytes = STANDARD
        .decode(content.replace('\n', ""))
        .unwrap_or_default();
    Ok(String::from_utf8(bytes).ok().into())
}

/// The volumes that the containers of one Compose service use now.
async fn container_mounts(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let s = swarm::load(app, actor, "compose", &i.text("composeId")).await?;
    let (_, target) = servers::reach(app, actor, s.server_id()).await?;
    let (own, service) = (s.app_name()?, i.text("serviceName"));
    let filters = if compose::is_stack(&s) {
        format!(
            "--filter {}",
            quote(&format!(
                "label=com.docker.swarm.service.name={own}_{service}"
            ))
        )
    } else {
        format!(
            "--filter {} --filter {}",
            quote(&format!("label=com.docker.compose.project={own}")),
            quote(&format!("label=com.docker.compose.service={service}"))
        )
    };
    let out = target
        .root(&format!(
            "docker ps -aq {filters} | xargs -r docker inspect --format '{{{{json .Mounts}}}}'"
        ))
        .await?
        .ok()?;
    let mut mounts: Vec<Value> = Vec::new();
    for line in out.lines() {
        for mount in serde_json::from_str::<Vec<Value>>(line).unwrap_or_default() {
            let known = |m: &Value| m["Name"] == mount["Name"] && m["Source"] == mount["Source"];
            if !mounts.iter().any(known) {
                mounts.push(mount);
            }
        }
    }
    Ok(mounts.into())
}

/// Whether the program that sends logs and metrics away runs on each server.
async fn agents(app: &App, actor: &Actor, name: &str, i: &Input) -> AppResult<Value> {
    let rows = public(app, actor, name, i, &[]).await?;
    let addresses = of_organization(app, actor, &shape::SERVER).await?;
    let rows = rows.as_array().into_iter().flatten().map(|row| {
        let id = row["serverId"].as_str().unwrap_or("local");
        let address = addresses.iter().find(|s| s["serverId"] == id);
        let address = address.map(|s| s["ipAddress"].clone()).unwrap_or_default();
        async move {
            let status = tokio::time::timeout(Duration::from_secs(8), agent(app, actor, id)).await;
            json!({
                "serverId": row["serverId"], "name": row["name"], "ipAddress": address,
                "telemetryProviderIds": row["providerIds"],
                "status": status.ok().and_then(Result::ok).unwrap_or("unknown"),
            })
        }
    });
    Ok(join_all(rows).await.into())
}

async fn agent(app: &App, actor: &Actor, server: &str) -> AppResult<&'static str> {
    let (_, target): (_, exec::Target) = servers::reach(app, actor, server).await?;
    let out = target
        .root("docker service ls --filter name=dokploy-vector --format '{{.Replicas}}'")
        .await?
        .ok()?;
    Ok(match out.trim().split_once('/') {
        None => "stopped",
        Some(("0", _)) => "not-running",
        Some(_) => "running",
    })
}

/// Only those who can change a storage may read its encryption key back.
async fn storages(app: &App, actor: &Actor) -> AppResult<Vec<Value>> {
    let mut rows = of_organization(app, actor, &shape::STORAGE).await?;
    for row in &mut rows {
        if !actor.is_admin() && row["encryptionKey"].is_string() {
            row["encryptionKey"] = MASK.into();
        }
    }
    Ok(rows)
}

/// Shown in place of a saved secret. Forms send it back when nobody typed a new one.
pub const MASK: &str = "********";

/// Leaves out secrets that were not typed again, which keeps the saved ones.
pub fn drop_masks(input: &mut Map<String, Value>) {
    input.retain(|_, value| value != MASK);
    for value in input.values_mut() {
        if let Some(inner) = value.as_object_mut() {
            drop_masks(inner);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_never_replace_a_secret() {
        let mut input =
            json!({"name": "a", "secretAccessKey": MASK, "config": {"token": MASK, "zone": "z"}})
                .as_object()
                .unwrap()
                .clone();
        drop_masks(&mut input);
        assert_eq!(
            Value::Object(input),
            json!({"name": "a", "config": {"zone": "z"}})
        );
    }
}
