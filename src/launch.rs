//! Puts a repository online from nothing but its address.

use axum::Form;
use axum::extract::{Query, State};
use axum::response::Redirect;
use maud::{Html, html};
use serde::Deserialize;
use serde_json::json;
use sqlx::Row;

use crate::access::{ASK, Actor};
use crate::build::{self, Access, Source};
use crate::error::{AppError, AppResult, bad};
use crate::exec::Target;
use crate::orgs::clean_name;
use crate::{App, apps, auto, crypto, databases, domains, git, projects, servers, swarm, ui};

#[derive(Default, Deserialize)]
pub struct Asked {
    #[serde(default)]
    account: String,
    #[serde(default)]
    repository: String,
    #[serde(default)]
    environment: String,
}

#[derive(Deserialize)]
pub struct Input {
    #[serde(default)]
    account: String,
    #[serde(default)]
    port: String,
    build_type: Option<String>,
    repository: String,
    #[serde(default)]
    branch: String,
    #[serde(default)]
    folder: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    environment: String,
    #[serde(default)]
    server: String,
    #[serde(default)]
    key: String,
    #[serde(default)]
    env: String,
    services: Option<String>,
    address: Option<String>,
}

/// What people copy from their browser, taken apart.
#[derive(Debug, Default, PartialEq)]
pub struct Place {
    pub url: String,
    pub branch: String,
    pub folder: String,
    pub name: String,
}

impl Place {
    pub fn read(text: &str) -> AppResult<Self> {
        let text = text.trim().trim_end_matches('/');
        let text = text.strip_prefix("git clone ").unwrap_or(text).trim();
        let ssh = text.starts_with("ssh://") || text.contains('@') && !text.contains("://");
        let known = [
            "github.com/",
            "gitlab.com/",
            "bitbucket.org/",
            "codeberg.org/",
        ];
        let url = if ssh || text.contains("://") {
            text.to_string()
        } else if text.split('/').next().is_some_and(|h| h.contains('.'))
            || known.iter().any(|h| text.starts_with(h))
        {
            format!("https://{text}")
        } else if text.split('/').filter(|p| !p.is_empty()).count() == 2 {
            format!("https://github.com/{text}")
        } else {
            return bad(
                "Paste the address of a repository, such as https://github.com/owner/name.",
            );
        };
        let mut place = Self::default();
        let url = url.split(['?', '#']).next().unwrap_or("");
        // https://github.com/owner/name/tree/main/apps/web, with /-/ before it on GitLab.
        let mark = match url.starts_with("https://bitbucket.org/") {
            true => "/src/",
            false => "/src/branch/",
        };
        let deep = url
            .split_once("/-/tree/")
            .or(url.split_once("/tree/"))
            .or(url.split_once(mark));
        let (url, rest) = match (ssh, deep) {
            (false, Some((url, rest))) => (url, rest),
            _ => (url, ""),
        };
        let (branch, folder) = rest.split_once('/').unwrap_or((rest, ""));
        // Bitbucket names the commit instead of the branch.
        if branch.len() != 40 || !branch.bytes().all(|b| b.is_ascii_hexdigit()) {
            place.branch = branch.into();
        }
        place.folder = folder.into();
        place.url = url.into();
        let last = url.rsplit(['/', ':']).next().unwrap_or("");
        place.name = last.trim_end_matches(".git").into();
        if place.name.is_empty() || !build::is_git_url(url) {
            return bad("This is not the address of a repository.");
        }
        Ok(place)
    }
}

pub async fn form(State(app): State<App>, actor: Actor, Query(q): Query<Asked>) -> AppResult<Html> {
    if !actor.may("create_services") {
        return Err(AppError::Forbidden(ASK));
    }
    let environments = databases::environments(&app, &actor).await?;
    let servers = servers::for_services(&app, &actor).await?;
    let keys = sqlx::query(
        r#"select "sshKeyId", name from opendeploy.shared_ssh_keys where "organizationId" = $1 order by name"#,
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    let options = git::source_options(&app, &actor, &q.account).await?;
    Ok(ui::page(
        &actor,
        "Deploy application",
        html! {
            @if servers.is_empty() {
                @if actor.is_admin(){ a.button href="/servers#new" { "Connect a server" } }
                @else { p { "An administrator needs to connect a deployment server." } }
            } @else if environments.is_empty() && !actor.may("create_projects") {
                p { "Ask an administrator for access to a project environment." }
            } @else {
                form.wizard method="post" action="/deploy" {
                    ol.wizard-progress aria-label="Progress" style="--steps:4" {
                        li { button.current type="button" data-stage-dot="0" aria-label="Source" aria-current="step" { span.sr-only { "Source" } } }
                        li { button type="button" data-stage-dot="1" aria-label="Repository" { span.sr-only { "Repository" } } }
                        li { button type="button" data-stage-dot="2" aria-label="Configuration" { span.sr-only { "Configuration" } } }
                        li { button type="button" data-stage-dot="3" aria-label="Review" { span.sr-only { "Review" } } }
                    }
                    section data-stage="Source" {
                        h2 { "Choose a source" }
                        (options)
                        p.muted { "Use an account for private repositories or paste a Git address in the next step." }
                        div.actions {
                            @for (source,title) in [("docker","Docker image"),("drop","ZIP upload")] {
                                a.button.quiet href=(format!("/applications?source={source}&environment={}#new",q.environment)) { (ui::icon("box")) (title) }
                            }
                        }
                        p.muted { "For Docker and ZIP, create an application first, then configure the image or upload the archive under Source." }
                    }
                    section data-stage="Repository" {
                        h2 { "Repository & branch" }
                        label { "Repository" input name="repository" data-git-repo value=(q.repository) required autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="https://github.com/owner/name"; }
                        label { "Branch" input name="branch" data-git-branch autocomplete="off" autocapitalize="off" placeholder="Default branch"; }
                        label { "SSH key" select name="key" {
                            option value="" { "None" }
                            @for k in &keys { option value=(k.get::<String, _>(0)) { (k.get::<String, _>(1)) } }
                        } }
                        p.muted { "Keep credentials out of the URL. A blank branch uses the repository default." }
                    }
                    section data-stage="Configuration" {
                        h2 { "Configure application" }
                        label { "Application name" input name="name" maxlength="100" placeholder="Repository name"; }
                        div.pair {
                            label { "Project / environment" select name="environment" {
                                @if actor.may("create_projects") { option value="" { "New project / production" } }
                                @for (id, name) in &environments { option value=(id) selected[*id == q.environment] { (name) } }
                            } }
                            label { "Server" select name="server" { @for (id, name) in &servers { option value=(id) { (name) } } } }
                            label { "Root directory" input name="folder" autocapitalize="off" placeholder="/"; }
                            label { "Build method" select name="build_type" {
                                @for (value,label) in build::TYPES { option value=(value) { (label) } }
                            } }
                        }
                        label { "Application port (PORT)" input type="number" name="port" min="1" max="65535" placeholder="Auto-detect"; }
                        label { "Environment variables" textarea.short name="env" placeholder="NAME=value" autocomplete="off" spellcheck="false" autocapitalize="off" {} }
                        (apps::check("services",true,"Detect and create databases with automatic builds"))
                        (apps::check("address",true,"Request a free web address"))
                    }
                    section data-stage="Review" hidden {
                        h2 { "Review deployment" }
                        dl.facts {}
                        p.muted { "This creates an application and starts its first deployment. Follow the build in Activity." }
                    }
                    footer.actions {
                        a.button.quiet href="/projects" { "Cancel" }
                        button type="submit" { (ui::icon("rocket")) "Deploy Application" }
                    }
                }
            }
        },
    ))
}

/// The branch that a repository opens with.
pub async fn default_branch(target: &Target, source: &Source) -> AppResult<String> {
    let out = target
        .root_secret(&build::default_branch_script(source)?)
        .await?;
    let text = match out.ok() {
        Ok(text) => text,
        Err(AppError::Remote(reason)) => {
            return bad(format!(
                "The repository could not be read. Check the address. If it is private, connect its Git account or choose an SSH key first.\n{}",
                reason
                    .lines()
                    .skip(1)
                    .take(3)
                    .collect::<Vec<_>>()
                    .join("\n")
            ));
        }
        Err(e) => return Err(e),
    };
    let branch = text.lines().find_map(|l| {
        l.strip_prefix("ref: refs/heads/")?
            .split_whitespace()
            .next()
    });
    match branch {
        Some(branch) => Ok(branch.into()),
        None => bad("This repository is empty. Push some code to it first."),
    }
}

pub async fn create(
    State(app): State<App>,
    actor: Actor,
    Form(i): Form<Input>,
) -> AppResult<Redirect> {
    if !actor.may("create_services") {
        return Err(AppError::Forbidden(ASK));
    }
    let mut actor = actor;
    let build_type = i.build_type.as_deref().unwrap_or("auto");
    if !build::TYPES.iter().any(|(t, _)| *t == build_type) {
        return bad("Choose a supported build method.");
    }
    let mut env = i.env.replace('\r', "");
    let port = if i.port.trim().is_empty() {
        None
    } else {
        let Ok(port @ 1..=65535) = i.port.parse::<u16>() else {
            return bad("Enter a port from 1 to 65535.");
        };
        if crate::envs::parse(&env).iter().any(|(k, _)| k == "PORT") {
            return bad("Set PORT only once, in the application port field or in variables.");
        }
        env.push_str(&format!("\nPORT={port}"));
        Some(port)
    };
    let (mut place, explicit) = if i.account.is_empty() {
        (Place::read(&i.repository)?, None)
    } else {
        if !i.key.is_empty() {
            return bad("Choose an account or an SSH key.");
        }
        let (url, found) = git::connected(&app, &actor, &i.account, &i.repository).await?;
        (Place::read(&url)?, Some(found))
    };
    if build::is_http_url(&place.url) && place.url.contains('@') {
        return bad("Use a connected account instead of credentials in the URL.");
    }
    for (given, own) in [
        (&i.branch, &mut place.branch),
        (&i.folder, &mut place.folder),
    ] {
        if !given.trim().is_empty() {
            *own = given.trim().to_string();
        }
    }
    let name = match i.name.trim() {
        "" => place.name.clone(),
        name => name.to_string(),
    };
    let name = clean_name(&name)?;
    if !build::is_repo_path(&place.folder) {
        return bad("Enter a folder inside the repository.");
    }
    let choices = servers::for_services(&app, &actor).await?;
    let server = match i.server.as_str() {
        "" => choices
            .first()
            .map(|(id, _)| id.clone())
            .unwrap_or_default(),
        id => id.to_string(),
    };
    servers::check(&app, &actor, &server).await?;
    let (_, target) = servers::open(&app, &actor, &server).await?;

    let account = if explicit.is_some() {
        explicit
    } else {
        match i.key.is_empty() && build::is_http_url(&place.url) {
            true => git::account_for(&app, &actor, &place.url).await?,
            false => None,
        }
    };
    if place.branch.is_empty() {
        place.branch = match &account {
            Some(found) => found.default_branch.clone(),
            None => {
                let access = match i.key.as_str() {
                    "" => Access::Open,
                    key => Access::Key(apps::git_key(&app.pool, &actor, key).await?),
                };
                let source = Source {
                    url: place.url.clone(),
                    branch: String::new(),
                    folder: String::new(),
                    submodules: false,
                    access,
                };
                default_branch(&target, &source).await?
            }
        };
    }
    build::check_source(&place.url, &place.branch)?;

    let environment = match i.environment.as_str() {
        "" => {
            if !actor.may("create_projects") {
                return bad("Choose a project.");
            }
            let (_, environment) = projects::insert(&app, &actor, name, "").await?;
            actor = crate::api::fresh(&app, actor).await?;
            environment
        }
        id => id.to_string(),
    };
    let id = apps::insert(&app, &actor, (name, ""), &server, &environment, "git").await?;
    actor = crate::api::fresh(&app, actor).await?;
    let base = format!("/applications/{id}");
    // Once saved, keep retries on this application's page.
    let launch: AppResult<Redirect> = async {
        match account {
            Some(found) => {
                let choice = git::ChooseInput {
                    account: found.account,
                    repository: found.path,
                    branch: place.branch,
                    folder: place.folder,
                    trigger: "push".into(),
                    submodules: Some("yes".into()),
                    tags: None,
                };
                git::choose(&app, &actor, "application", &id, choice).await?;
            }
            None => {
                let folder = (!place.folder.is_empty()).then_some(&place.folder);
                let key = (!i.key.is_empty()).then_some(&i.key);
                swarm::update(&app, "application", &id, &json!({
                    "customGitUrl": place.url, "customGitBranch": place.branch, "customGitBuildPath": folder,
                    "customGitSSHKeyId": key, "enableSubmodules": true,
                }))
                .await?;
            }
        }
        let s = swarm::load(&app, &actor, "application", &id).await?;
        s.check(&env)?;
        swarm::update(
            &app,
            "application",
            &id,
            &json!({"env": crypto::encrypt(&env),"buildType":build_type}),
        )
        .await?;
        auto::set_services(&app, &id, i.services.is_some()).await?;
        if let Some(port) = port {
            sqlx::query("update opendeploy.automatic set port=$1 where application_id=$2")
                .bind(i32::from(port))
                .bind(&id)
                .execute(&app.pool)
                .await?;
        }
        if i.address.is_some() {
            // Without one, the application can still run, and its page says how to add an address.
            if let Err(e) = domains::add_free(&app, &actor, &id).await {
                tracing::warn!("no free address for {id}: {e:?}");
            }
        }
        let job = apps::start_deploy(&app, &actor, &id, Some("First deployment")).await?;
        Ok(Redirect::to(&job))
    }.await;
    match launch {
        Ok(next) => Ok(next),
        Err(e) => {
            tracing::warn!("deployment setup failed for {id}: {}", e.status());
            Ok(Redirect::to(&format!("{base}?setup=failed#source")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_people_paste() {
        let place = |text| {
            Place::read(text)
                .map(|p| (p.url, p.branch, p.folder, p.name))
                .ok()
        };
        let is = |url: &str, branch: &str, folder: &str, name: &str| {
            Some((url.into(), branch.into(), folder.into(), name.into()))
        };
        let shop = "https://github.com/acme/shop";
        assert_eq!(
            place(" https://github.com/acme/shop/ "),
            is(shop, "", "", "shop")
        );
        assert_eq!(place("github.com/acme/shop"), is(shop, "", "", "shop"));
        assert_eq!(place("acme/shop"), is(shop, "", "", "shop"));
        assert_eq!(
            place("https://github.com/acme/shop?tab=readme"),
            is(shop, "", "", "shop")
        );
        assert_eq!(
            place("https://github.com/acme/shop/tree/dev/apps/web"),
            is(shop, "dev", "apps/web", "shop")
        );
        assert_eq!(
            place("https://gitlab.com/a/b/shop/-/tree/dev"),
            is("https://gitlab.com/a/b/shop", "dev", "", "shop")
        );
        assert_eq!(
            place("https://bitbucket.org/acme/shop/src/dev/apps/web"),
            is("https://bitbucket.org/acme/shop", "dev", "apps/web", "shop")
        );
        assert_eq!(
            place("https://bitbucket.org/acme/shop/src/0123456789abcdef0123456789abcdef01234567/"),
            is("https://bitbucket.org/acme/shop", "", "", "shop")
        );
        assert_eq!(
            place("https://codeberg.org/acme/shop/src/branch/dev/web"),
            is("https://codeberg.org/acme/shop", "dev", "web", "shop")
        );
        assert_eq!(
            place("git clone https://git.example.com/a/shop.git"),
            is("https://git.example.com/a/shop.git", "", "", "shop")
        );
        assert_eq!(
            place("git@github.com:acme/shop.git"),
            is("git@github.com:acme/shop.git", "", "", "shop")
        );
        for wrong in [
            "",
            "shop",
            "file:///etc/passwd",
            "https://",
            "ext::sh -c x/y",
        ] {
            assert_eq!(place(wrong), None, "{wrong}");
        }
    }
}
