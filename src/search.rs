//! Finds projects and services by name, in everything the caller may see.

use axum::extract::{Query, State};
use maud::{Html, html};
use serde::Deserialize;
use sqlx::{AssertSqlSafe, Row};

use crate::access::Actor;
use crate::error::AppResult;
use crate::projects::service_url;
use crate::runs::SERVICES;
use crate::{App, ui};

#[derive(Deserialize)]
pub struct Wanted {
    #[serde(default)]
    q: String,
}

const SHOWN: usize = 100;

pub async fn show(
    State(app): State<App>,
    actor: Actor,
    Query(i): Query<Wanted>,
) -> AppResult<Html> {
    let q = i.q.trim();
    let projects = sqlx::query(
        r#"select "projectId", name, coalesce(description, '') from project
           where "organizationId" = $1 and ($2::text[] is null or "projectId" = any($2))
             and position(lower($3) in lower(concat_ws(' ', name, description))) > 0
           order by name limit 100"#,
    )
    .bind(&actor.org_id)
    .bind(actor.projects())
    .bind(q)
    .fetch_all(&app.pool)
    .await?;
    let services = sqlx::query(AssertSqlSafe(format!(
        r#"select s.kind, s.id, s.name, s."appName", p.name, e.name
           from ({SERVICES}) s join environment e using ("environmentId") join project p using ("projectId")
           where s."organizationId" = $1 and ($2::text[] is null or s.id = any($2))
             and (position(lower($3) in lower(concat_ws(' ', s.name, s."appName", s.id))) > 0
               or exists (select 1 from domain d where s.id in (d."applicationId", d."composeId") and position(lower($3) in lower(d.host)) > 0))
           order by s.name, s.id limit 100"#
    )))
    .bind(&actor.org_id)
    .bind(actor.services())
    .bind(q)
    .fetch_all(&app.pool)
    .await?;
    let cut = projects.len() == SHOWN || services.len() == SHOWN;
    Ok(ui::page(
        &actor,
        "Search",
        html! {
            form.filter method="get" {
                label { (ui::icon("search")) input name="q" type="search" placeholder="Search projects and services..." aria-label="Search" value=(q) autofocus autocapitalize="off"; }
                button { "Search" }
            }
            @if projects.is_empty() && services.is_empty() { p.muted { "Nothing found." } }
            @if cut { p.muted { "Only the first " (SHOWN) " of each kind are shown." } }
            @if !projects.is_empty() {
                h2 { "Projects" }
                (ui::table(&["Project", "Description"], html! {
                    @for r in &projects {
                        tr {
                            td { a href=(format!("/projects/{}", r.get::<&str, _>(0))) { (r.get::<&str, _>(1)) } }
                            td { (r.get::<&str, _>(2)) }
                        }
                    }
                }))
            }
            @if !services.is_empty() {
                h2 { "Services" }
                (ui::table(&["Service", "Type", "Project", "Environment"], html! {
                    @for r in &services {
                        @let (kind, id): (&str, &str) = (r.get(0), r.get(1));
                        tr {
                            td { (ui::icon(match kind { "application" => "globe", "compose" => "layers", _ => "database" })) a href=(service_url(kind, id.into())) { (r.get::<&str, _>(2)) } div.muted { (r.get::<&str, _>(3)) } }
                            td { (kind) }
                            td { (r.get::<&str, _>(4)) }
                            td { (r.get::<&str, _>(5)) }
                        }
                    }
                }))
            }
        },
    ))
}

/// Suggestions use the same visibility predicates as the destination pages.
pub async fn commands(
    State(app): State<App>,
    actor: Actor,
    Query(i): Query<Wanted>,
) -> AppResult<axum::Json<Vec<(String, String, String)>>> {
    let q = i.q.trim().to_lowercase();
    let mut results: Vec<(String, String, String)> = vec![];
    if q.is_empty() || q.len() > 256 {
        return Ok(axum::Json(results));
    }
    let rows = sqlx::query(AssertSqlSafe(format!(r#"
        with svc as (select * from ({SERVICES}) s where "organizationId"=$1 and ($2::text[] is null or id=any($2))),
        matches as (
          select 'Projects' as kind, name, '/projects/' || "projectId" as href, concat_ws(' ',name,description) as words
            from project where "organizationId"=$1 and ($3::text[] is null or "projectId"=any($3))
          union all select kind,name, id,concat_ws(' ', name,id,"appName") from svc
          union all select 'Domains',host, case when kind='compose' then '/compose/'||id||'#domains' else '/applications/'||id||'/domains' end,host
            from svc join domain d on svc.id in (d."applicationId",d."composeId")
        )
        select kind,name,href from matches where position($4 in lower(words))>0 order by name,href limit 40
    "#))).bind(&actor.org_id).bind(actor.services()).bind(actor.projects()).bind(&q).fetch_all(&app.pool).await?;
    for row in rows {
        let kind: &str = row.get(0);
        let id: String = row.get(2);
        let (group, url) = match kind {
            "Projects" | "Domains" => (kind, id),
            "application" => ("Applications", service_url(kind, id)),
            "compose" => ("Compose", service_url(kind, id)),
            _ => ("Databases", service_url(kind, id)),
        };
        results.push((group.into(), row.get(1), url));
    }
    let visible = crate::jobs::VISIBLE;
    let jobs = sqlx::query(AssertSqlSafe(format!(
        "select id,title from opendeploy.job j where organization_id=$1 and {visible}
        and position($4 in lower(concat_ws(' ',title,id,status)))>0 order by created_at desc limit 8"
    ))).bind(&actor.org_id).bind(actor.services()).bind(&actor.email).bind(&q).fetch_all(&app.pool).await?;
    for r in jobs {
        results.push((
            "Activity".into(),
            r.get(1),
            format!("/jobs/{}", r.get::<&str, _>(0)),
        ));
    }
    if actor.may("docker") || actor.may("traefik_files") {
        let page = if actor.is_admin() {
            ""
        } else if actor.may("docker") {
            "/docker"
        } else {
            "/web/files"
        };
        for r in sqlx::query(r#"select "serverId",name from server where "organizationId"=$1 and position($2 in lower(name))>0 order by name limit 8"#)
            .bind(&actor.org_id).bind(&q).fetch_all(&app.pool).await? {
            results.push(("Servers".into(),r.get(1),format!("/servers/{}{page}",r.get::<&str,_>(0))));
        }
    }
    for r in sqlx::query(
        r#"select "tagId", name from tag where "organizationId" = $1
           and position($2 in lower(name)) > 0 order by lower(name), "tagId" limit 8"#,
    )
    .bind(&actor.org_id)
    .bind(&q)
    .fetch_all(&app.pool)
    .await?
    {
        results.push((
            "Tags".into(),
            r.get(1),
            format!("/projects?tag={}", r.get::<&str, _>(0)),
        ));
    }
    if actor.may("create_services") {
        if let Ok(Ok(entries)) = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            crate::templates::entries(&app, &actor, ""),
        )
        .await
        {
            // Catalog fields are private to templates.rs; read id and name from the serialized entries.
            let mut found: Vec<(String, String)> = serde_json::to_value(entries)
                .ok()
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default()
                .iter()
                .filter_map(|e| {
                    let name = e.get("name")?.as_str()?;
                    let id = e.get("id")?.as_str()?;
                    (crate::util::is_docker_name(id) && name.to_lowercase().contains(&q))
                        .then(|| (name.to_string(), id.to_string()))
                })
                .collect();
            found.sort_by(|a, b| {
                a.0.to_lowercase()
                    .cmp(&b.0.to_lowercase())
                    .then_with(|| a.1.cmp(&b.1))
            });
            for (name, id) in found.into_iter().take(8) {
                results.push(("Templates".into(), name, format!("/templates/{id}")));
            }
        }
    }
    Ok(axum::Json(results))
}
