//! One action for several services of a project.

use axum::Form;
use axum::extract::{Path, State};
use axum::response::Redirect;
use maud::{Html, html};
use serde_json::json;
use sqlx::AssertSqlSafe;

use crate::access::Actor;
use crate::api::form;
use crate::error::{AppError, AppResult, bad};
use crate::projects::service_url;
use crate::runs::{SERVICES, table};
use crate::{App, apps, compose, databases, icons, ui};

const ACTIONS: [(&str, &str); 5] = [
    ("deploy", "Deploy"),
    ("start", "Start"),
    ("restart", "Restart"),
    ("stop", "Stop"),
    ("delete", "Delete"),
];

pub struct Row {
    pub kind: String,
    pub id: String,
    pub name: String,
    pub status: String,
    pub icon: bool,
    pub server: String,
    pub domain: Option<String>,
    pub deployed: Option<String>,
    pub source: Option<String>,
    pub repo: Option<String>,
    pub branch: Option<String>,
    pub cpu: Option<f32>,
    pub memory: Option<f32>,
}

/// The services of one environment with a form to choose from them.
pub fn list(actor: &Actor, project: &str, rows: &[Row]) -> Html {
    html! {
        @let group = format!("bulk-{}",rows[0].id);
            div.grid data-canvas {
                @for s in rows {
                    @let url = service_url(&s.kind, s.id.clone());
                    @let dot_cleaned: String = s.status.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || *c == '-').collect();
                    @let dot_status = if dot_cleaned.is_empty() { "idle" } else { dot_cleaned.as_str() };
                    div class=(format!("tile canvas-node kind-{}", s.kind.to_lowercase())) data-node-id=(format!("{}:{}", s.kind, s.id)) data-service-id=(s.id.as_str()) data-kind=(s.kind.as_str()) data-server=(s.server.as_str()) data-recent=[s.deployed.as_deref()] {
                        div.tile-head {
                            input type="checkbox" name="service" form=(group) value=(format!("{}:{}", s.kind, s.id)) aria-label=(format!("Choose {}", s.name));
                            span class=(format!("dot {dot_status}")) aria-hidden="true" {}
                            a href=(url) { (s.name) }
                            @if s.domain.is_some() { (ui::icon("globe")) } @else if s.icon { (icons::image(&url)) } @else { (icons::of_kind(&s.kind)) }
                        }
                        p.muted { (s.server) @if let Some(host)=&s.domain { " · " (host) } }
                        @if let Some(repo)=s.repo.as_ref().or(s.source.as_ref()) { p.muted { (repo) @if let Some(branch)=&s.branch { " / " (branch) } } }
                        @if let Some(at)=&s.deployed { small.muted { "Last deployment " (at.replace('T'," ")) " UTC" } }
                        @if let (Some(cpu),Some(memory))=(s.cpu,s.memory) {
                            small.muted { (format!("{cpu:.1}% CPU · ")) (crate::monitor::show_value(memory,crate::monitor::Unit::Bytes)) " RAM" }
                        }
                        div.tile-foot {
                            @if s.status!="running" {
                                (ui::main_action(&format!("{url}/deploy"),if s.status=="done"{"Redeploy"}else{"Deploy"},Some("Deploy this service now?")))
                            }
                            a.button.quiet href=(format!("{url}/logs")) { "Logs" }
                            details.popup {
                                summary.button.quiet aria-label=(format!("Manage {}",s.name)) { "•••" }
                                div.flyout {
                                    a href=(url) { "Settings" }
                                    @if matches!(s.kind.as_str(),"application"|"compose") { (ui::action(&format!("{url}/start"),"Start",None,&[])) }
                                    (ui::action(&format!("{url}/restart"),"Restart",Some("Restart this service?"),&[]))
                                    (ui::action(&format!("{url}/stop"),"Stop",Some("Stop this service?"),&[]))
                                }
                            }
                        }
                    }
                }
            }
        form.services id=(group) method="post" action=(format!("/projects/{project}/services")) data-confirm="Do this with all chosen services?" {
            details {
                summary { "Change several at once" }
                label { "With the chosen services" select name="action" {
                    @for (value, name) in ACTIONS { @if value != "delete" || actor.may("delete_services") { option value=(value) { (name) } } }
                } }
                @if actor.may("delete_services") {
                    label.check { input type="checkbox" name="volumes" value="yes"; "When deleting, also delete their volumes with all data" }
                }
                button { "Apply" }
            }
        }
    }
}

async fn act(
    app: &App,
    actor: &Actor,
    kind: &str,
    id: &str,
    action: &str,
    volumes: bool,
) -> AppResult<Redirect> {
    let (state, actor) = (State(app.clone()), actor.clone());
    let delete = match volumes {
        true => json!({"volumes": "yes"}),
        false => json!({}),
    };
    let table = table(kind)?;
    if action == "delete" {
        let route = match table {
            "application" => "/applications/{id}/delete",
            "compose" => "/compose/{id}/delete",
            _ => "/databases/{kind}/{id}/delete",
        };
        actor.check(false, route, id)?;
    }
    let path = Path(id.to_string());
    match (table, action) {
        ("application", "deploy") => apps::deploy(state, actor, path).await,
        ("application", "start") => apps::start_service(state, actor, path).await,
        ("application", "restart") => apps::restart(state, actor, path).await,
        ("application", "stop") => apps::stop_service(state, actor, path).await,
        ("application", "delete") => apps::delete(state, actor, path, form(delete)?).await,
        ("compose", "deploy") => compose::deploy(state, actor, path).await,
        ("compose", "start") => compose::start(state, actor, path).await,
        ("compose", "restart") => compose::restart(state, actor, path).await,
        ("compose", "stop") => compose::stop(state, actor, path).await,
        ("compose", "delete") => compose::delete(state, actor, path, form(delete)?).await,
        (kind, action) => {
            let path = Path((kind.to_string(), id.to_string()));
            match action {
                "deploy" | "start" => databases::deploy(state, actor, path).await,
                "restart" => databases::restart(state, actor, path).await,
                "stop" => databases::stop(state, actor, path).await,
                "delete" => databases::delete(state, actor, path, form(delete)?).await,
                _ => bad("Choose what to do."),
            }
        }
    }
}

pub async fn apply(
    State(app): State<App>,
    actor: Actor,
    Path(project): Path<String>,
    Form(fields): Form<Vec<(String, String)>>,
) -> AppResult<Html> {
    let field = |name: &str| fields.iter().find(|(n, _)| n == name);
    let action = field("action").map_or("", |(_, v)| v.as_str());
    if !ACTIONS.iter().any(|(value, _)| *value == action) {
        return bad("Choose what to do.");
    }
    let chosen: Vec<(&str, &str)> = fields
        .iter()
        .filter(|(name, _)| name == "service")
        .filter_map(|(_, value)| value.split_once(':'))
        .collect();
    if chosen.is_empty() {
        return bad("Choose at least one service.");
    }
    let mut results = Vec::new();
    for (kind, id) in chosen {
        let name: Option<String> = sqlx::query_scalar(AssertSqlSafe(format!(
            r#"select svc.name from ({SERVICES}) svc join environment e using ("environmentId")
               where svc.kind = $1 and svc.id = $2 and e."projectId" = $3 and svc."organizationId" = $4 and ($5::text[] is null or svc.id = any($5))"#
        )))
        .bind(kind)
        .bind(id)
        .bind(&project)
        .bind(&actor.org_id)
        .bind(actor.services())
        .fetch_optional(&app.pool)
        .await?;
        let name = name.ok_or(AppError::NotFound)?;
        // One service that cannot do it must not keep the others from doing it.
        let volumes = field("volumes").is_some();
        let result = match Box::pin(act(&app, &actor, kind, id, action, volumes)).await {
            Ok(to) => Ok(to.location().to_string()),
            Err(AppError::BadRequest(m) | AppError::Remote(m)) => Err(m),
            Err(AppError::Forbidden(m)) => Err(m.to_string()),
            Err(e) => return Err(e),
        };
        results.push((name, result));
    }
    let title = ACTIONS.iter().find(|(value, _)| *value == action);
    Ok(ui::page(
        &actor,
        &format!(
            "{} {} services",
            title.map_or("", |(_, t)| t),
            results.len()
        ),
        html! {
            p { a href=(format!("/projects/{project}")) { "Back to the project" } }
            (ui::table(&["Service", ""], html! {
                @for (name, result) in &results {
                    tr {
                        td { (name) }
                        td { @match result {
                            Ok(to) if to.starts_with("/jobs/") => { "Started. " a href=(to) { "Watch" } },
                            Ok(_) => "Done",
                            Err(m) => { (ui::badge("error")) " " (m) },
                        } }
                    }
                }
            }))
        },
    ))
}
