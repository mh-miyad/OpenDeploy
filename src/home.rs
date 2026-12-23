use std::net::SocketAddr;

use axum::extract::{ConnectInfo, State};
use axum::http::HeaderMap;
use maud::{Html, html};
use sqlx::{AssertSqlSafe, Row};

use crate::access::Actor;
use crate::error::AppResult;
use crate::overview::STATUSES;
use crate::runs::SERVICES;
use crate::{App, jobs, quick_connect, ui};

fn count(n: i64, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

pub async fn show(
    State(app): State<App>,
    actor: Actor,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> AppResult<Html> {
    let s = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}), statuses as ({STATUSES})
           select count(*), count(*) filter (where kind = 'application'), count(*) filter (where kind = 'compose'),
             count(*) filter (where status = 'done'), count(*) filter (where status = 'running'),
             count(*) filter (where status = 'error'), count(distinct "serverId")
           from svc left join statuses t on t.id = svc.id
           where "organizationId" = $1 and ($2::text[] is null or svc.id = any($2))"#
    )))
    .bind(&actor.org_id)
    .bind(actor.services())
    .fetch_one(&app.pool)
    .await?;
    let n = |i: usize| s.get::<i64, _>(i);
    let (services, apps, compose) = (n(0), n(1), n(2));
    let (deployed, deploying, failed) = (n(3), n(4), n(5));
    let p = sqlx::query(
        r#"select count(distinct p."projectId"), count(e."environmentId") from project p
           left join environment e on e."projectId" = p."projectId" and ($3::text[] is null or e."environmentId" = any($3))
           where p."organizationId" = $1 and ($2::text[] is null or p."projectId" = any($2))"#,
    )
    .bind(&actor.org_id)
    .bind(actor.projects())
    .bind(actor.environments())
    .fetch_one(&app.pool)
    .await?;
    let projects: i64 = p.get(0);
    let remote: i64 = if actor.is_admin() {
        sqlx::query_scalar(r#"select count(*) from server where "organizationId" = $1"#)
            .bind(&actor.org_id)
            .fetch_one(&app.pool)
            .await?
    } else {
        n(6)
    };
    let servers = remote + i64::from(actor.local);
    let d = sqlx::query(AssertSqlSafe(format!(
        r#"with svc as ({SERVICES}) select count(*) filter (where d."createdAt"::timestamptz > now() - interval '7 days'),
             count(*) filter (where d."createdAt"::timestamptz <= now() - interval '7 days' and d."createdAt"::timestamptz > now() - interval '14 days')
           from deployment d join svc on svc.id = coalesce(d."applicationId", d."composeId")
           where svc."organizationId" = $1 and ($2::text[] is null or svc.id = any($2))"#
    )))
    .bind(&actor.org_id)
    .bind(actor.services())
    .fetch_one(&app.pool)
    .await?;
    let (last7, prev7): (i64, i64) = (d.get(0), d.get(1));
    let deploy_note = if prev7 == 0 {
        if last7 > 0 {
            "+100% vs prev 7d".to_string()
        } else {
            "no deploys yet".to_string()
        }
    } else {
        format!("{:+}% vs prev 7d", (last7 - prev7) * 100 / prev7)
    };
    let recent = jobs::recent(&app, &actor, 10).await?;
    let display: String =
        sqlx::query_scalar(r#"select coalesce("firstName", '') from "user" where id = $1"#)
            .bind(&actor.id)
            .fetch_optional(&app.pool)
            .await?
            .unwrap_or_default();
    let first = display.split_whitespace().next().unwrap_or("");
    let title = if first.is_empty() {
        "Welcome back".to_string()
    } else {
        format!("Welcome back, {first}")
    };

    Ok(ui::page(
        &actor,
        &title,
        html! {
            @if actor.local && actor.is_admin() && !quick_connect::confidential(peer, &headers) {
                p.muted { "This connection is not encrypted. " a href="/servers/local/web" { "Open OpenDeploy with HTTPS" } }
            }
            div.stats {
                a.stat href="/projects" { span { "Projects" } strong { (projects) } small { (count(p.get(1), "environment", "environments")) } }
                a.stat href="/overview" { span { "Services" } strong { (services) }
                    small { (count(apps, "app", "apps")) ", " (compose) " compose, " (count(services - apps - compose, "database", "databases")) } }
                a.stat href="/jobs" { span { "Deploys / 7d" } strong { (last7) } small { (deploy_note) } }
                div.stat { span { "Status" }
                    ul {
                        li.good { strong { (deployed + deploying) } " running" }
                        li.bad { strong { (failed) } " errored" }
                        li { strong { (services - deployed - deploying - failed) } " idle" }
                    }
                }
            }
            @if services == 0 && (actor.may("create_services") || actor.may("create_projects")) {
                div.card {
                    h2 { "Put your first service online" }
                    @if servers == 0 && actor.is_admin() { p { a.button href="/servers" { "Connect a server" } } p.muted { "Your applications run there. Any VPS will do." } }
                    @else if actor.may("create_services") { p { a.button href="/deploy" { "Deploy a repository" } } p.muted { "Paste a Git address. OpenDeploy finds the framework, builds it, sets up its databases and gives it an address." } }
                    ol.steps {
                        @if actor.is_admin() && !actor.local { li.done[servers > 0] { a href="/servers" { "Add a server" } p.muted { "Any VPS, with its IP address and password." } } }
                        @if actor.may("create_projects") { li.done[projects > 0] { a href="/projects#new" { "Create a project" } p.muted { "It keeps services that belong together in one place." } } }
                        @if actor.may("create_services") { li { a href="/applications" { "Deploy an application" } ", " a href="/databases" { "a database" } " or " a href="/templates" { "a template" } p.muted { "From Git, a Docker image or a zip file." } } }
                    }
                }
            }
            div.bar {
                h2 { "Recent deployments" }
                a href="/jobs" { "view all →" }
            }
            (recent)
        },
    ))
}
