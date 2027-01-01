//! Puts a dropped folder or zip file online from nothing else: makes the project, the application and
//! its address, and leaves it to the automatic build to find out what the files are.

use serde_json::{Value, json};

use crate::access::{ASK, Actor};
use crate::error::{AppError, AppResult, bad};
use crate::orgs::clean_name;
use crate::uploads::Temporary;
use crate::{App, api, apps, auto, domains, jobs, projects, servers, swarm, uploads};

pub struct New {
    pub name: String,
    pub environment: String,
    pub server: String,
    pub host: String,
}

pub fn allowed(actor: &Actor) -> AppResult<()> {
    match actor.may("create_services") {
        true => Ok(()),
        false => Err(AppError::Forbidden(ASK)),
    }
}

pub async fn create(app: &App, actor: &Actor, new: New, zip: Temporary) -> AppResult<Value> {
    allowed(actor)?;
    let name = match new.name.trim() {
        "" => "Website",
        name => clean_name(name)?,
    };
    uploads::check(&zip).await?;
    let server = match new.server.as_str() {
        "" => match servers::for_services(app, actor).await?.into_iter().next() {
            Some((id, _)) => id,
            None => return bad("Add a server first."),
        },
        id => id.to_string(),
    };
    servers::check(app, actor, &server).await?;
    servers::open(app, actor, &server).await?;

    let mut actor = actor.clone();
    let environment = match new.environment.as_str() {
        "" => {
            if !actor.may("create_projects") {
                return bad("Choose a project.");
            }
            let (_, environment) = projects::insert(app, &actor, name, "").await?;
            actor = api::fresh(app, actor).await?;
            environment
        }
        id => id.to_string(),
    };
    let id = apps::insert(app, &actor, (name, ""), &server, &environment, "drop").await?;
    actor = api::fresh(app, actor).await?;

    // The files are worth more than the address: without one the application still runs.
    let mut warnings = Vec::new();
    let host = new.host.trim();
    let mut has_address = false;
    if !host.is_empty() {
        match domains::add_own(app, &actor, &id, host).await {
            Ok(()) => has_address = true,
            Err(e) => warnings.push(format!("{host} could not be added. {}", jobs::reason(&e))),
        }
    }
    if !has_address && let Err(e) = domains::add_free(app, &actor, &id).await {
        warnings.push(format!("There is no free address. {}", jobs::reason(&e)));
    }
    let s = swarm::load(app, &actor, "application", &id).await?;
    let mut answer = json!({
        "applicationId": id,
        "name": name,
        "environmentId": environment,
        "projectId": s.project.id,
        "url": auto::address(app, &s).await?,
        "warnings": warnings,
    });
    let job = uploads::deploy(app, &actor, &id, "", Some(zip)).await?;
    if let (Value::Object(all), Value::Object(job)) = (&mut answer, api::job(Some(job))) {
        all.extend(job);
    }
    Ok(answer)
}
