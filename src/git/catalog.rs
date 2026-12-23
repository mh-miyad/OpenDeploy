//! Read one provider page at a time, using only server-side credentials.
use super::*;
use axum::Json;

pub(super) fn allowed(account: &Account, row: &Value) -> bool {
    if account.kind.id != "gitlab" {
        return true;
    }
    let groups = account.text("group_name");
    let namespace = &row["namespace"];
    let path = namespace["full_path"]
        .as_str()
        .unwrap_or_default()
        .to_lowercase();
    let mut groups = groups
        .split(',')
        .map(str::trim)
        .filter(|g| !g.is_empty())
        .peekable();
    if groups.peek().is_none() {
        return namespace["kind"] == "user";
    }
    groups.any(|g| {
        let g = g.to_lowercase();
        path == g || path.starts_with(&format!("{g}/"))
    })
}

pub async fn source_options(app: &App, actor: &Actor, selected: &str) -> AppResult<Html> {
    let choices = accounts(app, actor).await?;
    Ok(html! {
        label { "Source account"
            select name="account" {
                option value="" { "Git URL or SSH" }
                @for a in choices.iter().filter(|a|a.ready()) {
                    option value=(a.id) selected[a.id==selected] { (a.kind.name) " · " (a.name) }
                }
            }
        }
        @if actor.may("git") {
            div.sources {
                @for kind in &KINDS {
                    @if !choices.iter().any(|a|a.kind.id==kind.id && a.ready()) {
                        a.choice href=(format!("/git-accounts/new/{}",kind.id)) { "Connect " (kind.name) }
                    }
                }
                a href="/git-accounts" { "Manage providers" }
            }
        }
    })
}

pub async fn connected(
    app: &App,
    actor: &Actor,
    id: &str,
    path: &str,
) -> AppResult<(String, Reached)> {
    let a = find(app, actor, id).await?;
    let r = Client::new(app, &a).await?.repository(path.trim()).await?;
    Ok((
        format!("{}/{}", a.url(), r.path),
        Reached {
            account: a.id,
            path: r.path,
            default_branch: r.default_branch,
        },
    ))
}

#[derive(Deserialize)]
pub struct Page {
    account: String,
    page: u32,
    #[serde(default)]
    repository: String,
    #[serde(default)]
    q: String,
    #[serde(default)]
    owner: String,
}

// Actor checks create_services, git management or access to this exact service,
// depending on the calling page. Verify the service belongs to this organization too.
pub async fn catalog(
    State(app): State<App>,
    actor: Actor,
    Query(i): Query<Page>,
) -> AppResult<Json<Value>> {
    if i.page == 0 || i.q.len() > 512 || i.owner.len() > 256 {
        return bad("Invalid page or search.");
    }
    let mut parts = actor.path.split('/').skip(1);
    let area = parts.next().unwrap_or_default();
    let service = parts.next().unwrap_or_default();
    if matches!(area, "applications" | "compose") {
        swarm::load(
            &app,
            &actor,
            if area == "compose" {
                "compose"
            } else {
                "application"
            },
            service,
        )
        .await?;
    }
    let a = find(&app, &actor, &i.account).await?;
    if !a.ready() {
        return bad("Reconnect this account under Git providers.");
    }
    let result = page(&app, &a, &i).await;
    // Provider errors can echo request details. Return only a safe diagnosis.
    match result {
        Ok(v) => Ok(Json(v)),
        Err(AppError::Remote(m))
            if m.contains("429") || m.to_lowercase().contains("rate limit") =>
        {
            bad("Provider rate limit reached. Wait before retrying.")
        }
        Err(AppError::Remote(m))
            if m.contains("401") || m.contains("403") || m.contains("expired") =>
        {
            bad("Access denied or expired. Check repository permissions or reconnect the account.")
        }
        Err(AppError::Remote(_)) => {
            bad("Provider unavailable or repository inaccessible. Check the account and retry.")
        }
        Err(e) => Err(e),
    }
}

async fn page(app: &App, a: &Account, i: &Page) -> AppResult<Value> {
    let client = Client::new(app, a).await?;
    let mut default = String::new();
    let branches = !i.repository.is_empty();
    let (path, field) = if branches {
        let repo = client.repository(&i.repository).await?;
        default = repo.default_branch;
        let end = match a.kind.id {
            "gitlab" => "/repository/branches",
            "bitbucket" => "/refs/branches",
            _ => "/branches",
        };
        (format!("{}{end}", client.repository_path(&repo.path)?), "")
    } else {
        client.listing()
    };
    let separator = if path.contains('?') { '&' } else { '?' };
    let size = match a.kind.id {
        "bitbucket" => "pagelen=50",
        "gitea" => "limit=50",
        _ => "per_page=50",
    };
    let data = client
        .get(&format!(
            "{}{path}{separator}{size}&page={}",
            a.api()?,
            i.page
        ))
        .await?;
    let rows = match a.kind.id {
        "bitbucket" => &data["values"],
        _ if field.is_empty() => &data,
        _ => &data[field],
    }
    .as_array()
    .ok_or_else(|| AppError::Remote("Invalid provider response".into()))?;
    let more = match a.kind.id {
        "bitbucket" => data["next"].is_string(),
        "github" if !branches => data["total_count"]
            .as_u64()
            .map_or(rows.len() == 50, |n| u64::from(i.page) * 50 < n),
        "github" => rows.len() == 50,
        _ => !rows.is_empty(), // self-hosted instances can cap pages below 50
    };
    let query = i.q.trim().to_lowercase();
    let owner = i.owner.trim().to_lowercase();
    let mut items = Vec::new();
    for r in rows {
        if !branches && !allowed(a, r) {
            continue;
        }
        let name = if branches {
            r["name"].as_str()
        } else {
            r["path_with_namespace"]
                .as_str()
                .or(r["full_name"].as_str())
        };
        let Some(name) = name else {
            continue;
        };
        if !name.to_lowercase().contains(&query) {
            continue;
        }
        if !branches
            && (!name
                .rsplit_once('/')
                .is_some_and(|(p, _)| p.to_lowercase().contains(&owner))
                || check_path(name).is_err())
        {
            continue;
        }
        let visibility = if branches {
            if name == default { "Default" } else { "" }
        } else {
            r["visibility"].as_str().unwrap_or_else(|| {
                match r["private"].as_bool().or(r["is_private"].as_bool()) {
                    Some(true) => "Private",
                    Some(false) => "Public",
                    None => "",
                }
            })
        };
        items.push(json!({"name":name,"visibility":visibility}));
    }
    Ok(json!({"items":items,"more":more,"default":default}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gitlab_group_boundaries() {
        let a = Account {
            id: String::new(),
            provider: String::new(),
            kind: kind("gitlab").unwrap(),
            name: String::new(),
            user: String::new(),
            shared: true,
            row: json!({"group_name":"acme, team"}),
        };
        let group = |path: &str| json!({"namespace":{"kind":"group","full_path":path}});
        assert!(allowed(&a, &group("ACME/sub")));
        assert!(!allowed(&a, &group("acme-other")));
    }
}
