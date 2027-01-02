//! Language models on one's own servers, and chat agents for websites that answer with them. A model
//! runs as an ordinary Compose service, so its log, limits and removal are where they always are.

mod hardware;
mod hub;
mod model;
mod ollama;
pub mod widget;

use serde_json::{Value, json};
use sqlx::Row;

use crate::access::Actor;
use crate::api::{self, Input};
use crate::compose::{self, check_place};
use crate::error::{AppError, AppResult, bad};
use crate::orgs::clean_name;
use crate::templates::{Filled, NewService, add_service};
use crate::util::{app_name, is_host, random};
use crate::{App, crypto, databases, domains, notify, projects, servers};
use hardware::Level;
use model::Voice;

const MAX_INSTRUCTIONS: usize = 4000;
const MAX_GREETING: usize = 300;
const MAX_SITES: usize = 20;

fn admin_only(actor: &Actor) -> AppResult<()> {
    match actor.is_admin() {
        true => Ok(()),
        false => Err(AppError::Forbidden(
            "Only owners and admins can use AI models.",
        )),
    }
}

pub async fn read(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Value> {
    admin_only(actor)?;
    match action {
        "overview" => overview(app, actor).await,
        "hardware" => {
            let (_, target) = servers::reach(app, actor, &i.server()).await?;
            let facts = hardware::look(&target).await?;
            let fits: Vec<Value> = model::CATALOG
                .iter()
                .flat_map(|m| [(m, false), (m, true)])
                .map(|(m, voice)| {
                    let (level, text) = facts.fit(m, voice);
                    json!({"model": m.id, "voice": voice, "level": level.name(), "text": text})
                })
                .collect();
            Ok(json!({"facts": facts.json(), "fits": fits}))
        }
        "hub" => {
            let (_, target) = servers::reach(app, actor, &i.server()).await?;
            let facts = hardware::look(&target).await?;
            let (text, newest) = (i.text("search"), i.text("order") == "newest");
            let from_ollama = i.text("source") == "ollama";
            let tagged = from_ollama && text.contains(':') && !text.contains('/');
            let id = match tagged {
                true => Some(format!("{}{}", ollama::PREFIX, text.trim())),
                false => hub::named(&text),
            };
            let one = match id {
                Some(id) => match model::find(&id).await {
                    Err(AppError::NotFound) => None,
                    found => Some(found?),
                },
                None => None,
            };
            // Someone who names a model wants to know why it does not fit.
            let named = one.is_some();
            let found = match one {
                Some(model) => vec![model],
                None if from_ollama => ollama::search(&text, newest, facts.total).await?,
                None => hub::search(&text, newest, facts.total).await?,
            };
            let models: Vec<Value> = found
                .iter()
                .filter(|m| named || facts.fit(m, false).0 != Level::No)
                .map(|m| {
                    let fit = |voice| {
                        let (level, text) = facts.fit(m, voice);
                        json!({"model": m.id, "voice": voice, "level": level.name(), "text": text})
                    };
                    json!({"model": m.json(), "fits": [fit(false), fit(true)]})
                })
                .collect();
            Ok(models.into())
        }
        "access" => access(app, actor, &i.text("composeId")).await,
        "state" => {
            let row = installed(app, actor, &i.text("composeId")).await?;
            let server: Option<String> = row.get("server");
            let (_, target) =
                servers::reach(app, actor, server.as_deref().unwrap_or("local")).await?;
            model::state(
                &target,
                row.get("app_name"),
                row.get("bytes"),
                row.get("voice"),
                row.get::<String, _>("status") == "running",
            )
            .await
        }
        _ => Err(AppError::NotFound),
    }
}

pub async fn write(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Value> {
    admin_only(actor)?;
    match action {
        "install" => install(app, actor, i).await,
        "save" => save(app, actor, i).await,
        "remove" => {
            let gone =
                sqlx::query("delete from opendeploy.agent where id = $1 and organization_id = $2")
                    .bind(i.text("agentId"))
                    .bind(&actor.org_id)
                    .execute(&app.pool)
                    .await?;
            match gone.rows_affected() {
                0 => Err(AppError::NotFound),
                _ => Ok(api::done()),
            }
        }
        _ => Err(AppError::NotFound),
    }
}

async fn overview(app: &App, actor: &Actor) -> AppResult<Value> {
    let installed: Vec<Value> = sqlx::query_scalar(
        r#"select jsonb_build_object('composeId', c."composeId", 'name', c.name, 'model', m.model,
             'voice', m.voice, 'host', d.host, 'status', c."composeStatus", 'server', coalesce(s.name, 'This server'),
             'projectId', e."projectId", 'environmentId', e."environmentId")
           from opendeploy.local_model m join compose c on c."composeId" = m.compose_id
           join environment e on e."environmentId" = c."environmentId"
           join project p on p."projectId" = e."projectId"
           left join server s on s."serverId" = c."serverId"
           left join lateral (select host from domain where "composeId" = c."composeId"
             and "serviceName" = 'llm' and enabled order by "createdAt" limit 1) d on true
           where p."organizationId" = $1 order by c."createdAt""#,
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    let agents: Vec<Value> = sqlx::query_scalar(
        "select jsonb_build_object('agentId', id, 'composeId', compose_id, 'name', name,
           'instructions', instructions, 'greeting', greeting, 'color', color, 'sites', sites,
           'speech', speech, 'enabled', enabled)
         from opendeploy.agent where organization_id = $1 order by created_at",
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    let pair = |(id, name): (String, String)| json!({"id": id, "name": name});
    Ok(json!({
        "models": model::CATALOG.iter().map(model::Model::json).collect::<Vec<_>>(),
        "servers": servers::options(app, actor).await?.into_iter().map(pair).collect::<Vec<_>>(),
        "environments": databases::environments(app, actor).await?.into_iter().map(pair).collect::<Vec<_>>(),
        "languages": model::SPOKEN.iter().map(|v| json!({"id": v.language, "name": v.name})).collect::<Vec<_>>(),
        "installed": installed,
        "agents": agents,
        "panelUrl": notify::panel_url(app).await?,
    }))
}

async fn installed(app: &App, actor: &Actor, compose: &str) -> AppResult<sqlx::postgres::PgRow> {
    Ok(sqlx::query(
        r#"select m.bytes, m.voice, c.env, c."appName" as app_name, c."serverId" as server,
             c."composeStatus"::text as status
           from opendeploy.local_model m join compose c on c."composeId" = m.compose_id
           join environment e on e."environmentId" = c."environmentId"
           join project p on p."projectId" = e."projectId"
           where m.compose_id = $1 and p."organizationId" = $2"#,
    )
    .bind(compose)
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?)
}

async fn install(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let model = &model::find(&i.text("model")).await?;
    let voice = match i.flag("voice") {
        true => Some(
            Voice::of(&i.text("language"))
                .ok_or_else(|| AppError::BadRequest("Choose the language of the voice.".into()))?,
        ),
        false => None,
    };
    let (server, mut environment) = (i.server(), i.text("environmentId"));
    let own = i.text("host").trim().to_lowercase();
    if !own.is_empty() && !is_host(&own) {
        return bad("Enter a domain such as ai.example.com.");
    }
    let (_, target) = servers::open(app, actor, &server).await?;
    if let (Level::No, reason) = hardware::look(&target).await?.fit(model, voice.is_some()) {
        return bad(reason);
    }
    let actor = &if environment.is_empty() {
        environment = projects::insert(app, actor, "AI", "").await?.1;
        api::fresh(app, actor.clone()).await?
    } else {
        actor.clone()
    };
    let place = check_place(app, actor, &server, &environment).await?;
    let new = NewService {
        name: &model.name,
        app_name: &app_name("local-ai"),
        environment: &environment,
        server: place,
        file: &model::compose_file(model, voice),
    };
    let host = match (i.flag("public"), own.is_empty()) {
        (false, _) => None,
        (true, false) => Some(own),
        (true, true) => Some(domains::test_host(app, new.app_name, place).await?),
    };
    let secure = host.is_some() && !i.text("host").trim().is_empty();
    let filled = Filled {
        env: format!("{}=sk-{}", model::KEY, random(40)),
        files: Vec::new(),
        domains: host
            .map(|host| (host, "/".into(), "llm".into(), model::PORT))
            .into_iter()
            .collect(),
    };
    let compose = api::last_part(&add_service(app, actor, new, &filled).await?);
    if secure {
        sqlx::query(
            r#"update domain set https = true, "certificateType" = 'letsencrypt' where "composeId" = $1"#,
        )
        .bind(&compose)
        .execute(&app.pool)
        .await?;
    }
    sqlx::query(
        "insert into opendeploy.local_model (compose_id, model, bytes, voice, language)
         values ($1, $2, $3, $4, $5)",
    )
    .bind(&compose)
    .bind(&*model.id)
    .bind(model.bytes as i64)
    .bind(voice.is_some())
    .bind(voice.map_or("en", |voice| voice.language))
    .execute(&app.pool)
    .await?;
    let job = compose::start_deploy(app, actor, &compose, Some("Deploy the model")).await?;
    let mut answer = api::job(Some(job));
    answer["composeId"] = compose.into();
    Ok(answer)
}

/// Where other programs reach a model, and the key they have to send.
async fn access(app: &App, actor: &Actor, compose: &str) -> AppResult<Value> {
    let env: Option<String> = installed(app, actor, compose).await?.get("env");
    let env = crypto::decrypt(&env.unwrap_or_default())?;
    let key = env
        .lines()
        .find_map(|line| line.trim().strip_prefix(model::KEY)?.strip_prefix('='));
    let url: Option<String> = sqlx::query_scalar(
        r#"select case when https then 'https://' else 'http://' end || host || '/v1' from domain
           where "composeId" = $1 and "serviceName" = 'llm' and enabled order by "createdAt" limit 1"#,
    )
    .bind(compose)
    .fetch_optional(&app.pool)
    .await?;
    Ok(json!({"url": url, "key": key}))
}

/// The address of a website the way browsers send it: scheme, name and port, nothing else.
fn origin(site: &str) -> Option<String> {
    let site = site.trim();
    let full = match site.contains("://") {
        true => site.to_string(),
        false => format!("https://{site}"),
    };
    let url = reqwest::Url::parse(&full).ok()?;
    let origin = url.origin();
    (matches!(url.scheme(), "http" | "https") && url.username().is_empty())
        .then(|| origin.ascii_serialization())
}

async fn save(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let name = i.text("name");
    let name = clean_name(&name)?;
    let (instructions, greeting) = (i.text("instructions"), i.text("greeting"));
    if instructions.chars().count() > MAX_INSTRUCTIONS {
        return bad(format!(
            "The knowledge can have up to {MAX_INSTRUCTIONS} characters. A small model forgets the rest."
        ));
    }
    if greeting.chars().count() > MAX_GREETING {
        return bad(format!(
            "The greeting can have up to {MAX_GREETING} characters."
        ));
    }
    let color = i.text("color").to_ascii_lowercase();
    let digits = color.strip_prefix('#').unwrap_or("");
    if digits.len() != 6 || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return bad("Choose a color such as #2563eb.");
    }
    let mut sites = Vec::new();
    for site in i.list("sites")?.iter().filter(|s| !s.trim().is_empty()) {
        let Some(site) = origin(site) else {
            return bad(format!(
                "{site} is not the address of a website. Enter it like https://example.com."
            ));
        };
        if !sites.contains(&site) {
            sites.push(site);
        }
    }
    if sites.len() > MAX_SITES {
        return bad(format!("Up to {MAX_SITES} websites are possible."));
    }
    let compose = i.text("composeId");
    let model = installed(app, actor, &compose).await.map_err(|e| match e {
        AppError::NotFound => AppError::BadRequest("Choose one of the installed models.".into()),
        e => e,
    })?;
    let speech = i.flag("speech");
    if speech && !model.get::<bool, _>("voice") {
        return bad("This model was installed without a voice, so it cannot read answers aloud.");
    }
    let id = match i.text("agentId") {
        id if id.is_empty() => random(21),
        id => id,
    };
    let saved = sqlx::query(
        "insert into opendeploy.agent
           (id, organization_id, compose_id, name, instructions, greeting, color, sites, speech, enabled)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (id) do update set compose_id = excluded.compose_id, name = excluded.name,
           instructions = excluded.instructions, greeting = excluded.greeting, color = excluded.color,
           sites = excluded.sites, speech = excluded.speech, enabled = excluded.enabled
         where opendeploy.agent.organization_id = excluded.organization_id",
    )
    .bind(&id)
    .bind(&actor.org_id)
    .bind(&compose)
    .bind(name)
    .bind(instructions.trim())
    .bind(greeting.trim())
    .bind(&color)
    .bind(&sites)
    .bind(speech)
    .bind(i.flag("enabled"))
    .execute(&app.pool)
    .await?;
    match saved.rows_affected() {
        0 => Err(AppError::NotFound),
        _ => Ok(json!({"agentId": id})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn websites_become_origins() {
        for (typed, wanted) in [
            ("example.com", Some("https://example.com")),
            (
                " https://Shop.Example.com/a?b ",
                Some("https://shop.example.com"),
            ),
            ("http://localhost:5173", Some("http://localhost:5173")),
            ("https://example.com:443", Some("https://example.com")),
            ("ftp://example.com", None),
            ("https://me:pw@example.com", None),
            ("not a site", None),
        ] {
            assert_eq!(origin(typed).as_deref(), wanted, "{typed}");
        }
    }
}
