//! Azure DevOps: accounts with a personal access token, their repositories and branches.

use super::*;
use crate::api::{Input, done};
use crate::crypto;
use crate::trpc::details::MASK;
use crate::trpc::shape;

pub const ID: &str = "azure-devops";

// The newest version that Azure DevOps Server 2019 understands.
const API_VERSION: &str = "5.0";

async fn fetch(url: &str, token: &str, path: &str) -> AppResult<Vec<Value>> {
    let mark = if path.contains('?') { '&' } else { '?' };
    let response = HTTP
        .get(format!("{url}{path}{mark}api-version={API_VERSION}"))
        .header(header::ACCEPT, "application/json")
        .basic_auth("", Some(token))
        .send()
        .await
        .map_err(|e| {
            AppError::Remote(format!("Azure DevOps did not answer: {}.", e.without_url()))
        })?;
    let status = response.status();
    // A wrong token gets a sign-in page with status 203 instead of 401.
    if matches!(status.as_u16(), 203 | 401) {
        return Err(AppError::Remote(
            "Azure DevOps rejected the personal access token.".into(),
        ));
    }
    if !status.is_success() {
        return Err(AppError::Remote(format!(
            "Azure DevOps refused the request ({status}). Check the organization address and the rights of the token."
        )));
    }
    let mut body: Value = response.json().await.unwrap_or_default();
    match body["value"].take() {
        Value::Array(list) => Ok(list),
        _ => Err(AppError::Remote(
            "The answer did not come from Azure DevOps. Check the organization address.".into(),
        )),
    }
}

/// Names of projects and repositories may hold spaces, but never a slash.
fn check_name(name: &str) -> AppResult<()> {
    let odd = |c: char| c == '/' || c == '\\' || c.is_control();
    if name.is_empty() || name == "." || name == ".." || name.len() > 256 || name.contains(odd) {
        return bad("Choose a repository.");
    }
    Ok(())
}

fn repository_path(project: &str, repository: &str) -> AppResult<String> {
    check_name(project)?;
    check_name(repository)?;
    Ok(format!("{}/_git/{}", encode(project), encode(repository)))
}

/// The part of the clone address after the organization.
pub(super) fn path_of(s: &Service) -> AppResult<String> {
    repository_path(
        s.text("azureDevopsProject"),
        s.text("azureDevopsRepository"),
    )
}

pub(super) fn token_of(account: &Account) -> AppResult<String> {
    crypto::decrypt(account.text("personalAccessToken")).map_err(|_| {
        AppError::Remote(
            "The token of this account could not be decrypted. Enter it again under Git accounts."
                .into(),
        )
    })
}

pub(super) async fn repositories(account: &Account, token: &str) -> AppResult<Vec<Value>> {
    let list = fetch(account.url(), token, "/_apis/git/repositories").await?;
    Ok(list
        .iter()
        .map(|r| json!({"id": r["id"], "name": r["name"], "project": r["project"]["name"]}))
        .collect())
}

async fn branches(
    account: &Account,
    token: &str,
    project: &str,
    repository: &str,
) -> AppResult<Vec<Value>> {
    check_name(project)?;
    check_name(repository)?;
    let path = format!(
        "/{}/_apis/git/repositories/{}/refs?filter=heads/",
        encode(project),
        encode(repository)
    );
    Ok(fetch(account.url(), token, &path)
        .await?
        .iter()
        .filter_map(|r| {
            let name = r["name"].as_str()?.strip_prefix("refs/heads/")?;
            Some(json!({"name": name, "commit": {"id": r["objectId"]}}))
        })
        .collect())
}

async fn account(app: &App, actor: &Actor, id: &str) -> AppResult<Account> {
    let account = find(app, actor, id).await?;
    if account.kind.id != ID {
        return Err(AppError::NotFound);
    }
    Ok(account)
}

/// The token that was typed, or nothing if the field was left as it was.
fn typed(i: &Input) -> String {
    let token = i.text("personalAccessToken").trim().to_string();
    if token == MASK { String::new() } else { token }
}

fn may_add(actor: &Actor) -> AppResult<()> {
    if actor.is_admin() || actor.may("git") {
        return Ok(());
    }
    Err(AppError::Forbidden("You may not add Git accounts."))
}

async fn create(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    may_add(actor)?;
    let name = i.text("name");
    let name = clean_name(&name)?;
    let url = service_url(&i.text("organizationUrl"))?;
    let token = typed(i);
    if token.is_empty() {
        return bad("Enter the personal access token.");
    }
    let provider = random(21);
    let mut tx = app.pool.begin().await?;
    sqlx::query(
        r#"insert into git_provider ("gitProviderId", name, "providerType", "createdAt", "organizationId", "userId")
           values ($1, $2, 'azure-devops', $3, $4, $5)"#,
    )
    .bind(&provider)
    .bind(name)
    .bind(now_iso())
    .bind(&actor.org_id)
    .bind(&actor.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"insert into azure_devops ("azureDevopsId", "organizationUrl", "personalAccessToken", "gitProviderId")
           values ($1, $2, $3, $4)"#,
    )
    .bind(random(21))
    .bind(url)
    .bind(crypto::encrypt(&token))
    .bind(&provider)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(done())
}

async fn update(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let old = account(app, actor, &i.text("azureDevopsId")).await?;
    let old = editable(app, actor, &old.id).await?;
    let name = i.text("name");
    let name = clean_name(&name)?;
    let url = service_url(&i.text("organizationUrl"))?;
    let token = typed(i);
    // Otherwise the saved token could be sent to any server by editing the address.
    if token.is_empty() && url != old.url() {
        return bad("Enter the token again, because the address has changed.");
    }
    let mut tx = app.pool.begin().await?;
    sqlx::query(
        r#"update azure_devops set "organizationUrl" = $1,
             "personalAccessToken" = coalesce($2, "personalAccessToken") where "azureDevopsId" = $3"#,
    )
    .bind(url)
    .bind((!token.is_empty()).then(|| crypto::encrypt(&token)))
    .bind(&old.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(r#"update git_provider set name = $1 where "gitProviderId" = $2"#)
        .bind(name)
        .bind(&old.provider)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(done())
}

async fn test(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    may_add(actor)?;
    let url = service_url(&i.text("organizationUrl"))?;
    let mut token = typed(i);
    let id = i.text("azureDevopsId");
    if token.is_empty() && !id.is_empty() {
        let saved = account(app, actor, &id).await?;
        if saved.editable(actor) {
            if url != saved.url() {
                return bad("Enter the token again, because the address has changed.");
            }
            token = token_of(&saved)?;
        }
    }
    if token.is_empty() {
        return bad("Enter the personal access token.");
    }
    let count = fetch(&url, &token, "/_apis/git/repositories").await?.len();
    Ok(format!("Found {count} repositories").into())
}

/// Every provider the caller may use, or one of them, without the token.
async fn shown(app: &App, accounts: &[&Account]) -> AppResult<Vec<Value>> {
    let ids: Vec<String> = accounts.iter().map(|a| a.id.clone()).collect();
    let mut rows = shape::find(app, &shape::AZURE, shape::AZURE.id, &ids).await?;
    shape::one(
        app,
        &mut rows,
        "gitProvider",
        "gitProviderId",
        &shape::GIT_PROVIDER,
    )
    .await?;
    Ok(rows)
}

pub(super) async fn run(app: &App, actor: &Actor, action: &str, i: &Input) -> AppResult<Value> {
    let id = i.text("azureDevopsId");
    match action {
        "create" => create(app, actor, i).await,
        "update" => update(app, actor, i).await,
        "testConnection" => test(app, actor, i).await,
        "azureDevopsProviders" => {
            let all = accounts(app, actor).await?;
            let own: Vec<&Account> = all.iter().filter(|a| a.kind.id == ID).collect();
            Ok(shown(app, &own)
                .await?
                .iter()
                .map(|r| shape::pick(r, &["azureDevopsId", "gitProvider"]))
                .collect())
        }
        "one" => {
            let found = account(app, actor, &id).await?;
            let mut rows = shown(app, &[&found]).await?;
            rows.pop().ok_or(AppError::NotFound)
        }
        "getRepositories" => {
            let found = account(app, actor, &id).await?;
            Ok(repositories(&found, &token_of(&found)?).await?.into())
        }
        "getBranches" if id.is_empty() => Ok(json!([])),
        "getBranches" => {
            let found = account(app, actor, &id).await?;
            let token = token_of(&found)?;
            let list = branches(&found, &token, &i.text("project"), &i.text("repository")).await?;
            Ok(list.into())
        }
        _ => Err(AppError::NotFound),
    }
}

/// Stores the repository that the form of a service chose.
pub async fn choose(
    app: &App,
    actor: &Actor,
    table: &'static str,
    id: &str,
    i: &Input,
    folder: String,
) -> AppResult<()> {
    swarm::load(app, actor, table, id).await?;
    let found = account(app, actor, &i.text("azureDevopsId")).await?;
    let (project, repository) = (
        i.text("azureDevopsProject"),
        i.text("azureDevopsRepository"),
    );
    check_name(&project)?;
    check_name(&repository)?;
    let branch = i.text("azureDevopsBranch");
    if !is_git_ref(&branch) {
        return bad("Choose a branch.");
    }
    if !is_repo_path(&folder) {
        return bad("Enter a path inside the repository.");
    }
    let mut row = json!({
        "sourceType": ID, "azureDevopsId": found.id, "azureDevopsProject": project,
        "azureDevopsRepository": repository, "azureDevopsBranch": branch,
    });
    if i.has("enableSubmodules") {
        row["enableSubmodules"] = i.flag("enableSubmodules").into();
    }
    if table == "application" {
        row["azureDevopsBuildPath"] = if folder.is_empty() {
            "/".into()
        } else {
            folder.into()
        };
    } else if !folder.is_empty() {
        row["composePath"] = folder.into();
    }
    if i.has("watchPaths") {
        row["watchPaths"] = webhook::clean_patterns(i.list("watchPaths")?)?.into();
    }
    swarm::update(app, table, id, &row).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clone_paths_encode_names() {
        assert_eq!(
            repository_path("My Project", "a&b").unwrap(),
            "My%20Project/_git/a%26b"
        );
        for bad in ["", "..", "a/b", "a\nb"] {
            assert!(repository_path(bad, "r").is_err(), "{bad:?}");
        }
    }
}
