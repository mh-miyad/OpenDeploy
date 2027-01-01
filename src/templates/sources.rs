//! Places that templates come from: sites in the form of the Dokploy catalog, and Git repositories
//! at any host. A repository is read once and its templates are kept in the database.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Path, State};
use axum::response::Response;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use regex::{Captures, Regex};
use serde_json::{Value, json};
use serde_yaml_ng::Value as Yaml;
use sqlx::Row;

use super::{Entry, fetch, site};
use crate::access::Actor;
use crate::build::{self, Access, Source as Repository};
use crate::error::{AppError, AppResult, bad};
use crate::exec::Target;
use crate::launch::Place;
use crate::orgs::clean_name;
use crate::util::{is_docker_name, quote, random};
use crate::{App, apps, git, icons};

const MAX_SOURCES: i64 = 50;
const MAX_TEMPLATES: usize = 3000;
const PATIENCE: Duration = Duration::from_secs(150);
const KEEP: Duration = Duration::from_secs(600);

/// Picks what templates are made of from `git ls-tree -r -l`: the files next to a Compose file.
/// Links are left out, because they could point at files of this server.
const PICK: &str = r#"
{
  split($1, m, / +/); size = m[4] + 0; path = $2; name = path; sub(/.*\//, "", name)
  dir = substr(path, 1, length(path) - length(name))
  if (m[1] !~ /^100/ || path ~ /^"/ || ("/" path) ~ /\/(\.[^\/]*|node_modules|vendor)\//) next
  if (path == "meta.json") { if (size > 4000000) next; has[dir] = has[dir] }
  else if (size > 524288) next
  else if (name ~ /^(docker-)?compose\.ya?ml$/) has[dir] = 1
  else if (name !~ /^(template\.toml|meta\.json|[Rr][Ee][Aa][Dd][Mm][Ee]\.md|\.?env\.(example|sample|template|dist))$/ &&
    !(name ~ /\.(png|svg|jpe?g|webp)$/ && size <= 307200)) next
  n++; dirs[n] = dir; sizes[n] = size; lines[n] = m[3] "\t" path
}
END {
  for (i = 1; i <= n; i++) if (has[dirs[i]] || lines[i] ~ /\tmeta\.json$/ && dirs[i] == "") {
    total += sizes[i]
    if (total > 60000000) { print "The templates of this repository are larger than 60 MB." > "/dev/stderr"; exit 3 }
    print lines[i]
  }
}"#;

static CACHE: LazyLock<Mutex<HashMap<String, (Instant, Vec<Entry>)>>> =
    LazyLock::new(Default::default);

/// A template that was read from a repository.
pub struct Stored {
    pub slug: String,
    pub url: String,
    pub branch: String,
    pub key: Option<String>,
    /// The Compose file, ready to be used on its own.
    pub file: String,
    /// The path of the Compose file in the repository.
    pub path: String,
    pub config: Option<String>,
    pub env: String,
    pub logo: Option<String>,
    /// Whether it needs other files of the repository, for example to build an image.
    pub repository: bool,
    /// Whether `file` differs from the one in the repository.
    pub changed: bool,
}

pub enum Origin {
    Site { base: String, id: String },
    Stored(Box<Stored>),
}

fn normalize_base(url: &str) -> &str {
    let url = url.trim().trim_end_matches('/');
    url.strip_suffix("/meta.json").unwrap_or(url)
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_unspecified()
                && !v.is_broadcast()
                && !v.is_documentation()
                && !v.is_multicast()
                && a != 0
                && a < 240
                && !(a == 100 && (64..128).contains(&b))
                && !(a == 198 && (18..=19).contains(&b))
                && !(a == 192 && (b == 0 && c == 0 || b == 88 && c == 99))
                && v.octets() != [168, 63, 129, 16]
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..=0x3fff).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && !(0x3ff0..=0x3fff).contains(&a)
        }
    }
}

fn is_safe_host(host: &str) -> bool {
    if let Some(v6) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return v6
            .parse::<Ipv6Addr>()
            .is_ok_and(|ip| is_public_ip(IpAddr::V6(ip)));
    }
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        return is_public_ip(IpAddr::V4(ip));
    }
    if let Ok(ip) = host.parse::<Ipv6Addr>() {
        return is_public_ip(IpAddr::V6(ip));
    }
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    !host.is_empty()
        && host.contains('.')
        && host != "localhost"
        && !host.ends_with(".localhost")
        && !host.ends_with(".local")
        && !host.ends_with(".internal")
}

pub(super) fn is_safe_url(url: &reqwest::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(is_safe_host)
}

pub(super) async fn check_dns(url: &reqwest::Url) -> AppResult<()> {
    let has_proxy = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]
        .iter()
        .any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty()));
    if has_proxy {
        return Ok(());
    }
    let Some(host) = url.host_str() else {
        return bad("The template address is not valid.");
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let port = url.port_or_known_default().unwrap_or(443);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| AppError::Remote(format!("The host {host} could not be resolved.")))?;
    let mut saw_any = false;
    for addr in addrs {
        saw_any = true;
        if !is_public_ip(addr.ip()) {
            return bad("Template sources must use a public HTTP or HTTPS address.");
        }
    }
    if !saw_any {
        return bad("The template address could not be resolved.");
    }
    Ok(())
}

fn check_source_url(url: &str) -> AppResult<()> {
    if build::is_http_url(url) {
        let Ok(parsed) = reqwest::Url::parse(url) else {
            return bad("Enter a valid HTTP or HTTPS address.");
        };
        if !is_safe_url(&parsed) {
            return bad("Template sources must use a public HTTP or HTTPS address.");
        }
        return Ok(());
    }
    let host = if url.starts_with("ssh://") {
        reqwest::Url::parse(url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
    } else if url.contains("://") {
        None
    } else {
        url.split_once(':')
            .map(|(left, _)| left.rsplit_once('@').map_or(left, |(_, h)| h).to_string())
    };
    if !host.as_deref().is_some_and(is_safe_host) {
        return bad("Template sources must use a public address.");
    }
    Ok(())
}

pub fn clean_base(url: &str) -> AppResult<String> {
    let url = normalize_base(url);
    if !build::is_http_url(url) || url.contains(['@', '?', '#']) {
        return bad("Enter the address of a template site, such as https://templates.example.com.");
    }
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return bad("Enter the address of a template site, such as https://templates.example.com.");
    };
    if !is_safe_url(&parsed) {
        return bad("Template sources must use a public HTTP or HTTPS address.");
    }
    Ok(url.into())
}

pub async fn allowed_base(app: &App, actor: &Actor, base: &str) -> AppResult<String> {
    let normalized = normalize_base(base);
    if normalized == site() {
        return Ok(normalized.into());
    }
    let base = clean_base(base)?;
    let allowed: bool = sqlx::query_scalar(
        "select exists(select 1 from opendeploy.template_source
         where organization_id = $1 and kind = 'site' and url = $2)",
    )
    .bind(&actor.org_id)
    .bind(&base)
    .fetch_one(&app.pool)
    .await?;
    if !allowed {
        return bad("Choose templates from the default catalog or a saved template source.");
    }
    Ok(base)
}

/// The templates of a site.
pub async fn at(base: &str) -> AppResult<Vec<Entry>> {
    if base != site() {
        clean_base(base)?;
    }
    let known = CACHE.lock().unwrap().get(base).cloned();
    if let Some((_, list)) = known.filter(|(at, _)| at.elapsed() < KEEP) {
        return Ok(list);
    }
    let text = fetch(base, "meta.json").await?;
    let mut list: Vec<Entry> = serde_json::from_str(&text)
        .map_err(|_| AppError::Remote(format!("{base}/meta.json is not a list of templates.")))?;
    list.retain(|e| is_docker_name(&e.id));
    for e in &mut list {
        if !e.logo.is_empty() && !e.logo.contains(['/', '?', '#']) {
            e.picture = format!("{base}/blueprints/{}/{}", e.id, e.logo);
        }
    }
    let mut cache = CACHE.lock().unwrap();
    cache.retain(|_, (at, _)| at.elapsed() < KEEP);
    cache.insert(base.into(), (Instant::now(), list.clone()));
    Ok(list)
}

/// All templates that the organization can use. A source that does not answer is left out.
pub async fn everything(app: &App, actor: &Actor) -> AppResult<Vec<Entry>> {
    let mut list = Vec::new();
    let rows = sqlx::query(
        "select t.id, t.entry, t.source_id, t.logo is not null
         from opendeploy.template t join opendeploy.template_source s on s.id = t.source_id
         where s.organization_id = $1 order by t.id",
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    for r in &rows {
        let id: String = r.get(0);
        let Ok(mut entry) = serde_json::from_value::<Entry>(r.get(1)) else {
            continue;
        };
        if r.get(3) {
            entry.picture = format!("/api/templates/{id}/logo");
        }
        entry.id = id;
        entry.source = Some(r.get(2));
        list.push(entry);
    }
    let sites = sqlx::query(
        "select id, url from opendeploy.template_source where organization_id = $1 and kind = 'site'",
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    let sites: Vec<(String, String)> = sites.iter().map(|r| (r.get(0), r.get(1))).collect();
    let answers =
        futures_util::future::join_all(sites.iter().map(|(_, url)| async { at(url).await })).await;
    for ((source, url), found) in sites.iter().zip(answers) {
        match found {
            Ok(found) => list.extend(found.into_iter().map(|mut e| {
                e.id = format!("{source}.{}", e.id);
                e.source = Some(source.clone());
                e
            })),
            Err(e) => tracing::warn!("templates of {url}: {e:?}"),
        }
    }
    match at(&site()).await {
        Ok(found) => list.extend(found),
        Err(e) if list.is_empty() => return Err(e),
        Err(e) => tracing::warn!("template catalog: {e:?}"),
    }
    Ok(list)
}

/// Finds a template by the ID that `everything` gives it, or at the site `base`.
pub async fn find(app: &App, actor: &Actor, id: &str, base: &str) -> AppResult<Origin> {
    if !is_docker_name(id) {
        return Err(AppError::NotFound);
    }
    if !base.trim().is_empty() {
        return Ok(Origin::Site {
            base: allowed_base(app, actor, base).await?,
            id: id.into(),
        });
    }
    if let Some((source, slug)) = id.split_once('.') {
        let row = sqlx::query(
            "select s.kind, s.url, s.branch, s.ssh_key_id, t.file, t.path, t.config, t.env, t.logo, t.repository, t.changed
             from opendeploy.template_source s left join opendeploy.template t on t.source_id = s.id and t.id = $3
             where s.id = $1 and s.organization_id = $2",
        )
        .bind(source)
        .bind(&actor.org_id)
        .bind(id)
        .fetch_optional(&app.pool)
        .await?;
        if let Some(r) = row {
            if r.get::<&str, _>(0) == "site" {
                return Ok(Origin::Site {
                    base: r.get(1),
                    id: slug.into(),
                });
            }
            return Ok(Origin::Stored(Box::new(Stored {
                slug: slug.into(),
                url: r.get(1),
                branch: r.get(2),
                key: r.get(3),
                file: r.get::<Option<String>, _>(4).ok_or(AppError::NotFound)?,
                path: r.get(5),
                config: r.get(6),
                env: r.get(7),
                logo: r.get(8),
                repository: r.get(9),
                changed: r.get(10),
            })));
        }
    }
    Ok(Origin::Site {
        base: site(),
        id: id.into(),
    })
}

pub async fn list(app: &App, actor: &Actor) -> AppResult<Value> {
    let rows = sqlx::query(
        "select s.id, s.name, s.url, s.kind, s.branch, s.folder, s.read_at::text,
           (select count(*) from opendeploy.template t where t.source_id = s.id)
         from opendeploy.template_source s where s.organization_id = $1 order by s.created_at",
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    let mut list = Vec::new();
    for r in &rows {
        let (url, kind): (String, String) = (r.get(2), r.get(3));
        let mut one = json!({
            "sourceId": r.get::<String, _>(0), "name": r.get::<String, _>(1), "url": url, "kind": kind,
            "branch": r.get::<String, _>(4), "folder": r.get::<String, _>(5),
            "readAt": r.get::<Option<String>, _>(6), "templates": r.get::<i64, _>(7),
        });
        if kind == "site" {
            match at(&url).await {
                Ok(found) => one["templates"] = found.len().into(),
                Err(AppError::Remote(reason)) => one["error"] = reason.into(),
                Err(e) => return Err(e),
            }
        }
        list.push(one);
    }
    Ok(list.into())
}

fn only_admins(actor: &Actor) -> AppResult<()> {
    match actor.is_admin() {
        true => Ok(()),
        false => Err(AppError::Forbidden(
            "Only an owner or admin of the organization can change where templates come from.",
        )),
    }
}

/// Known Git hosts, SSH addresses and `.git` are repositories. Anything else may be a site.
fn may_be_site(url: &str) -> bool {
    let host = url
        .split_once("://")
        .map(|(_, rest)| rest.split('/').next().unwrap_or(""));
    build::is_http_url(url)
        && !url.ends_with(".git")
        && !matches!(
            host,
            Some("github.com" | "gitlab.com" | "bitbucket.org" | "codeberg.org")
        )
}

pub async fn add(
    app: &App,
    actor: &Actor,
    url: &str,
    name: &str,
    branch: &str,
    key: &str,
) -> AppResult<Value> {
    only_admins(actor)?;
    let count: i64 = sqlx::query_scalar(
        "select count(*) from opendeploy.template_source where organization_id = $1",
    )
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    if count >= MAX_SOURCES {
        return bad("There are already 50 template sources. Remove one first.");
    }
    let url = url.trim();
    if build::is_http_url(url) {
        check_source_url(url)?;
    }
    let id = random(12);
    let mut place = Place::default();
    let mut templates = Vec::new();
    let mut is_site = false;
    if may_be_site(url)
        && let Ok(base) = clean_base(url)
        && at(&base).await.is_ok()
    {
        if base == site() {
            return bad("The community catalog is always in the list.");
        }
        is_site = true;
        place.name = base.split_once("://").map_or("", |(_, h)| h).into();
        place.url = base;
    } else {
        place = Place::read(url)?;
        check_source_url(&place.url)?;
        let owner = place.url.trim_end_matches('/').rsplit(['/', ':']).nth(1);
        if let Some(owner) = owner.filter(|o| !o.is_empty() && !o.contains('.')) {
            place.name = format!("{owner}/{}", place.name);
        }
        if !branch.trim().is_empty() {
            place.branch = branch.trim().into();
        }
    }
    let name = match name.trim() {
        "" => place.name.clone(),
        name => name.into(),
    };
    let name = clean_name(&name)?.to_string();
    let known: bool = sqlx::query_scalar(
        "select exists(select 1 from opendeploy.template_source
         where organization_id = $1 and url = $2 and folder = $3 and branch = $4)",
    )
    .bind(&actor.org_id)
    .bind(&place.url)
    .bind(&place.folder)
    .bind(&place.branch)
    .fetch_one(&app.pool)
    .await?;
    if known {
        return bad("This source is already in the list.");
    }
    let key = (!key.trim().is_empty()).then(|| key.trim());
    if !is_site {
        templates = read(app, actor, &place, key).await?;
    }
    let mut tx = app.pool.begin().await?;
    sqlx::query(
        "insert into opendeploy.template_source (id, organization_id, name, url, kind, branch, folder, ssh_key_id, read_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, now())",
    )
    .bind(&id)
    .bind(&actor.org_id)
    .bind(&name)
    .bind(&place.url)
    .bind(if is_site { "site" } else { "repository" })
    .bind(&place.branch)
    .bind(&place.folder)
    .bind(key)
    .execute(&mut *tx)
    .await?;
    save(&mut tx, &id, &templates).await?;
    tx.commit().await?;
    let found = match is_site {
        true => at(&place.url).await?.len(),
        false => templates.len(),
    };
    Ok(json!({"sourceId": id, "name": name, "templates": found}))
}

pub async fn refresh(app: &App, actor: &Actor, id: &str) -> AppResult<Value> {
    only_admins(actor)?;
    let r = sqlx::query(
        "select name, url, kind, branch, folder, ssh_key_id from opendeploy.template_source
         where id = $1 and organization_id = $2",
    )
    .bind(id)
    .bind(&actor.org_id)
    .fetch_optional(&app.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let place = Place {
        name: r.get(0),
        url: r.get(1),
        branch: r.get(3),
        folder: r.get(4),
    };
    let count = if r.get::<&str, _>(2) == "site" {
        CACHE.lock().unwrap().remove(&place.url);
        at(&place.url).await?.len()
    } else {
        let templates = read(app, actor, &place, r.get::<Option<&str>, _>(5)).await?;
        let mut tx = app.pool.begin().await?;
        save(&mut tx, id, &templates).await?;
        tx.commit().await?;
        templates.len()
    };
    sqlx::query("update opendeploy.template_source set read_at = now() where id = $1")
        .bind(id)
        .execute(&app.pool)
        .await?;
    Ok(json!({"sourceId": id, "templates": count}))
}

pub async fn remove(app: &App, actor: &Actor, id: &str) -> AppResult<()> {
    only_admins(actor)?;
    let gone = sqlx::query(
        "delete from opendeploy.template_source where id = $1 and organization_id = $2",
    )
    .bind(id)
    .bind(&actor.org_id)
    .execute(&app.pool)
    .await?;
    match gone.rows_affected() {
        0 => Err(AppError::NotFound),
        _ => Ok(()),
    }
}

pub async fn logo(
    State(app): State<App>,
    actor: Actor,
    Path(id): Path<String>,
) -> AppResult<Response> {
    let logo: Option<Option<String>> = sqlx::query_scalar(
        "select t.logo from opendeploy.template t join opendeploy.template_source s on s.id = t.source_id
         where t.id = $1 and s.organization_id = $2",
    )
    .bind(&id)
    .bind(&actor.org_id)
    .fetch_optional(&app.pool)
    .await?;
    icons::answer(logo.flatten())
}

async fn save(tx: &mut sqlx::PgConnection, source: &str, templates: &[New]) -> AppResult<()> {
    sqlx::query("delete from opendeploy.template where source_id = $1")
        .bind(source)
        .execute(&mut *tx)
        .await?;
    for t in templates {
        sqlx::query(
            "insert into opendeploy.template (id, source_id, entry, file, path, config, env, logo, repository, changed)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(format!("{source}.{}", t.slug))
        .bind(source)
        .bind(&t.entry)
        .bind(&t.file)
        .bind(&t.path)
        .bind(&t.config)
        .bind(&t.env)
        .bind(&t.logo)
        .bind(t.repository)
        .bind(t.changed)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// How to reach a repository: through a connected account, with a key, or openly.
async fn reach(
    app: &App,
    actor: &Actor,
    place: &Place,
    key: Option<&str>,
) -> AppResult<Repository> {
    let mut url = place.url.clone();
    let access = match key {
        Some(key) => Access::Key(apps::git_key(&app.pool, actor, key).await?),
        None if build::is_http_url(&url) => match git::account_for(app, actor, &url).await? {
            Some(found) => {
                let (address, access) = git::access(app, actor, &found).await?;
                url = address;
                access
            }
            None => Access::Open,
        },
        None => Access::Open,
    };
    Ok(Repository {
        url,
        branch: place.branch.clone(),
        folder: String::new(),
        submodules: false,
        access,
    })
}

/// The branch that the repository of a template opens with.
pub async fn main_branch(app: &App, actor: &Actor, t: &Stored) -> AppResult<String> {
    let place = Place {
        url: t.url.clone(),
        ..Default::default()
    };
    let source = reach(app, actor, &place, t.key.as_deref()).await?;
    crate::launch::default_branch(&Target::Local, &source).await
}

fn read_script(source: &Repository) -> AppResult<String> {
    let (access, config) = build::access_script(source)?;
    let branch = match source.branch.as_str() {
        "" => String::new(),
        branch => format!("--branch {} ", quote(branch)),
    };
    Ok(format!(
        "set -e
{access}repo=$work/repo
(ulimit -f 2097152; timeout 120 git {config}clone -q --bare --depth 1 {branch}-- {} \"$repo\")
git -C \"$repo\" -c core.quotePath=false ls-tree -r -l --full-tree HEAD > \"$work/all\"
awk -F '\\t' {} \"$work/all\" > \"$work/list\"
cat \"$work/list\"
echo
cut -f 1 \"$work/list\" | git -C \"$repo\" cat-file --batch | base64 -w 0
echo
cut -f 2 \"$work/all\" | head -c 20000000
",
        quote(&source.url),
        quote(PICK)
    ))
}

async fn read(app: &App, actor: &Actor, place: &Place, key: Option<&str>) -> AppResult<Vec<New>> {
    if !place.branch.is_empty() && !build::is_git_ref(&place.branch) {
        return bad("Enter a valid branch.");
    }
    if build::is_http_url(&place.url) && place.url.contains('@') {
        return bad("Use a connected account instead of credentials in the address.");
    }
    check_source_url(&place.url)?;
    let source = reach(app, actor, place, key).await?;
    let out = Target::Local
        .secret(&read_script(&source)?, PATIENCE)
        .await?;
    if out.code != 0 {
        let said: Vec<_> = out
            .stderr
            .lines()
            .filter(|l| !l.is_empty())
            .take(3)
            .collect();
        return bad(format!(
            "The repository could not be read. Check the address and the branch. If it is private, connect its Git account first.\n{}",
            said.join("\n")
        ));
    }
    let text = out.stdout;
    let folder = place.folder.trim_matches('/').to_string();
    let name = place.name.clone();
    let templates = tokio::task::spawn_blocking(move || collect(&text, &name, &folder))
        .await
        .map_err(|e| AppError::Internal(e.into()))??;
    match templates.len() {
        0 => bad(
            "No template was found there. A template is a folder with a Compose file, such as docker-compose.yml or compose.yaml.",
        ),
        n if n > MAX_TEMPLATES => bad(
            "This repository has more than 3000 templates. Give the address of one of its folders.",
        ),
        _ => Ok(templates),
    }
}

#[derive(Debug)]
struct New {
    slug: String,
    entry: Value,
    file: String,
    path: String,
    config: Option<String>,
    env: String,
    logo: Option<String>,
    repository: bool,
    changed: bool,
}

type Files<'a> = HashMap<&'a str, HashMap<&'a str, Vec<u8>>>;

/// Takes the output of `git cat-file --batch` apart.
fn contents(mut data: &[u8]) -> Option<Vec<Vec<u8>>> {
    let mut list = Vec::new();
    while !data.is_empty() {
        let end = data.iter().position(|b| *b == b'\n')?;
        let head = std::str::from_utf8(&data[..end]).ok()?;
        let size: usize = head.rsplit(' ').next()?.parse().ok()?;
        list.push(data.get(end + 1..end + 1 + size)?.to_vec());
        data = data.get(end + size + 2..)?;
    }
    Some(list)
}

fn collect(output: &str, repository: &str, folder: &str) -> AppResult<Vec<New>> {
    let broken = || AppError::Remote("The repository gave an answer that cannot be read.".into());
    let (list, rest) = match output.strip_prefix('\n') {
        Some(_) => return Ok(Vec::new()),
        None => output.split_once("\n\n").ok_or_else(broken)?,
    };
    let (data, paths) = rest.split_once('\n').ok_or_else(broken)?;
    let data = STANDARD.decode(data).map_err(|_| broken())?;
    let data = contents(&data).ok_or_else(broken)?;
    let picked: Vec<&str> = list
        .lines()
        .filter_map(|l| Some(l.split_once('\t')?.1))
        .collect();
    if picked.len() != data.len() {
        return Err(broken());
    }
    let mut files = Files::new();
    for (path, content) in picked.into_iter().zip(data) {
        let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
        files.entry(dir).or_default().insert(name, content);
    }
    let paths: BTreeSet<&str> = paths.lines().collect();
    let catalog: HashMap<String, Value> = files
        .get("")
        .and_then(|f| f.get("meta.json"))
        .and_then(|d| serde_json::from_slice::<Vec<Value>>(d).ok())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| Some((v["id"].as_str()?.to_string(), v)))
        .collect();

    let inside =
        |dir: &str| folder.is_empty() || dir == folder || dir.starts_with(&format!("{folder}/"));
    let mut dirs: Vec<&str> = files.keys().copied().filter(|d| inside(d)).collect();
    dirs.sort_unstable();
    let mut taken = HashSet::new();
    let mut templates = Vec::new();
    for dir in dirs {
        let Some(mut new) = template(dir, &files[dir], &paths, &catalog, repository) else {
            continue;
        };
        if !taken.insert(new.slug.clone()) {
            new.slug = slug(&dir.replace('/', "-"));
            let mut number = 2;
            while !taken.insert(new.slug.clone()) {
                new.slug = format!("{}-{number}", slug(dir));
                number += 1;
            }
        }
        templates.push(new);
    }
    Ok(templates)
}

fn slug(text: &str) -> String {
    let text: String = text
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let parts: Vec<_> = text.split('-').filter(|p| !p.is_empty()).collect();
    let text: String = parts.join("-").chars().take(80).collect();
    match text.trim_matches('-') {
        "" => "template".into(),
        text => text.into(),
    }
}

fn title(name: &str) -> String {
    let words = name.split(['-', '_', ' ']).filter(|w| !w.is_empty());
    let words = words.map(|w| {
        let mut letters = w.chars();
        let first = letters.next().map(|c| c.to_uppercase().to_string());
        first.unwrap_or_default() + letters.as_str()
    });
    words.collect::<Vec<_>>().join(" ")
}

/// The first sentence-like line of a README, without its Markdown.
fn description(readme: &str) -> String {
    static LINK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"!?\[([^\]]*)\]\([^)]*\)").unwrap());
    let mut code = false;
    for line in readme.lines().map(str::trim) {
        if line.starts_with("```") {
            code = !code;
        }
        if code
            || line.ends_with(':')
            || line.starts_with(['#', '<', '|', '`', '-', '*', '=', '>', '!', '['])
        {
            continue;
        }
        let line = LINK.replace_all(line, "$1").replace(['*', '`'], "");
        if line.chars().filter(|c| c.is_alphabetic()).count() >= 20 {
            return line.chars().take(240).collect();
        }
    }
    String::new()
}

fn template(
    dir: &str,
    files: &HashMap<&str, Vec<u8>>,
    paths: &BTreeSet<&str>,
    catalog: &HashMap<String, Value>,
    repository: &str,
) -> Option<New> {
    let text = |name: &str| {
        let data = files.get(name)?;
        let text = String::from_utf8(data.clone()).ok()?;
        (!text.contains('\0')).then_some(text)
    };
    let (compose, file) = [
        "docker-compose.yml",
        "docker-compose.yaml",
        "compose.yml",
        "compose.yaml",
    ]
    .into_iter()
    .find_map(|name| Some((name, text(name)?)))?;
    let folder = dir.rsplit('/').next().unwrap_or("");
    let own = if folder.is_empty() {
        repository
    } else {
        folder
    };
    let config = text("template.toml").filter(|t| t.parse::<toml::Table>().is_ok());
    let looked = look(&file, dir, paths, config.is_some())?;
    let meta = text("meta.json")
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(|v| v.is_object())
        .or_else(|| catalog.get(own).cloned())
        .unwrap_or_default();
    let readme = files.keys().find(|n| n.eq_ignore_ascii_case("readme.md"));
    let said = |key: &str| {
        let text = meta[key].as_str().unwrap_or("").trim();
        text.chars().take(400).collect::<String>()
    };
    let or =
        |text: String, other: &dyn Fn() -> String| if text.is_empty() { other() } else { text };
    let mut tags: Vec<String> = match meta["tags"].as_array() {
        Some(tags) => tags
            .iter()
            .filter_map(|t| t.as_str().map(Into::into))
            .collect(),
        None => looked.images.clone(),
    };
    tags.truncate(8);
    let picture = Some(said("logo"))
        .filter(|name| !name.is_empty())
        .and_then(|name| files.get(name.as_str()))
        .or_else(|| {
            files.iter().find_map(|(name, data)| {
                let (stem, end) = name.rsplit_once('.')?;
                let is_picture = matches!(end, "png" | "svg" | "jpg" | "jpeg" | "webp");
                (is_picture && matches!(stem, "logo" | "icon")).then_some(data)
            })
        })
        .and_then(|data| icons::encode(data).ok());
    let words = own.split(['-', '_']).chain(tags.iter().map(String::as_str));
    let logo = picture.or_else(|| icons::known(words));
    let env = [
        ".env.example",
        ".env.sample",
        ".env.template",
        ".env.dist",
        "env.example",
        "env.sample",
        "env.template",
        "env.dist",
    ];
    let env = env.into_iter().find_map(text).unwrap_or_default();

    let path = if dir.is_empty() {
        compose.into()
    } else {
        format!("{dir}/{compose}")
    };
    // On its own the file lies in the root of the service, in the repository it keeps its folder.
    let up = match looked.repository {
        true => "../".repeat(path.matches('/').count() + 1),
        false => "../".into(),
    };
    let ready = match config {
        Some(_) => file.clone(),
        None => settle(&file, &looked.folders, &up),
    };
    Some(New {
        slug: slug(own),
        entry: json!({
            "name": or(said("name"), &|| title(own)),
            "description": or(said("description"), &|| {
                readme.and_then(|n| text(n)).map(|t| description(&t)).unwrap_or_default()
            }),
            "version": said("version"),
            "tags": tags,
            "links": if meta["links"].is_object() { meta["links"].clone() } else { json!({}) },
        }),
        changed: ready != file,
        file: ready,
        path,
        config,
        env: if looked.has_config {
            String::new()
        } else {
            env.replace('\r', "")
        },
        logo,
        repository: looked.repository,
    })
}

#[derive(Debug, Default)]
struct Looked {
    /// Whether the Compose file needs other files of the repository.
    repository: bool,
    has_config: bool,
    /// Folders for data next to the Compose file, as they are written in it.
    folders: Vec<String>,
    images: Vec<String>,
}

/// Joins a relative path with a folder of the repository. Nothing if it leads outside.
fn join(dir: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = dir.split('/').filter(|p| !p.is_empty()).collect();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

fn exists(paths: &BTreeSet<&str>, path: &str) -> bool {
    let below = format!("{path}/");
    path.is_empty()
        || paths.contains(path)
        || paths
            .range(below.as_str()..)
            .next()
            .is_some_and(|p| p.starts_with(&below))
}

fn look(file: &str, dir: &str, paths: &BTreeSet<&str>, has_config: bool) -> Option<Looked> {
    let mut yaml: Yaml = serde_yaml_ng::from_str(file).ok()?;
    yaml.apply_merge().ok()?;
    let services = yaml.get("services")?.as_mapping()?;
    if services.is_empty() {
        return None;
    }
    let mut looked = Looked {
        has_config,
        repository: yaml.get("include").is_some(),
        ..Default::default()
    };
    let named = |key: &str| {
        let list = yaml.get(key).and_then(Yaml::as_mapping);
        list.is_some_and(|m| m.values().any(|v| v.get("file").is_some()))
    };
    looked.repository |= named("configs") || named("secrets");
    for service in services.values() {
        looked.repository |= service.get("build").is_some() || service.get("extends").is_some();
        if let Some(image) = service.get("image").and_then(Yaml::as_str) {
            let name = image.split(['@', '$']).next().unwrap_or("");
            let name = name.rsplit('/').next().unwrap_or("");
            let name = name.split(':').next().unwrap_or("").to_string();
            if !name.is_empty() && !looked.images.contains(&name) {
                looked.images.push(name);
            }
        }
        let env_files = match service.get("env_file") {
            Some(Yaml::Sequence(list)) => list.clone(),
            Some(one) => vec![one.clone()],
            None => Vec::new(),
        };
        // The variables of a service are always written to `.env`.
        looked.repository |= env_files.iter().any(|f| {
            let name = f.as_str().or(f.get("path").and_then(Yaml::as_str));
            !matches!(name, Some(".env" | "./.env"))
        });
        let volumes = service.get("volumes").and_then(Yaml::as_sequence);
        for volume in volumes.into_iter().flatten() {
            let source = match volume {
                Yaml::String(s) => s.split(':').next().unwrap_or(""),
                v => v.get("source").and_then(Yaml::as_str).unwrap_or(""),
            };
            let relative = source == "." || source.starts_with("./") || source.starts_with("../");
            if !relative || (has_config && source.starts_with("../files")) {
                continue;
            }
            match join(dir, source) {
                Some(path) if !exists(paths, &path) && !source.contains('$') => {
                    if !looked.folders.iter().any(|f| f == source) {
                        looked.folders.push(source.into());
                    }
                }
                Some(_) => looked.repository = true,
                None => return None,
            }
        }
    }
    Some(looked)
}

/// Makes a Compose file that was written for a computer of its own fit for a shared server.
fn settle(file: &str, folders: &[String], up: &str) -> String {
    // The web server and the panel hold these ports, and a domain leads to the service anyway.
    static PORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?m)((?:^[ \t]*-|\[|,)[ \t]*["']?)(?:0\.0\.0\.0:)?(?:80|443|3000):(\d+)"#)
            .unwrap()
    });
    let mut text = PORT.replace_all(file, "$1$2").into_owned();
    // Each deployment replaces the folder of the code, so data has to live next to it.
    for folder in folders {
        let find = format!(
            r#"(?m)((?:-|\[|,|source:)[ \t]*["']?){}(["':\s]|$)"#,
            regex::escape(folder)
        );
        let clean: Vec<_> = folder
            .split('/')
            .filter(|p| !matches!(*p, "" | "." | ".."))
            .collect();
        let clean = clean.join("/");
        text = Regex::new(&find)
            .expect("an escaped path")
            .replace_all(&text, |m: &Captures| {
                format!("{}{up}files/{clean}{}", &m[1], &m[2])
            })
            .into_owned();
    }
    text
}

/// The service that visitors most likely want to see, and its port.
pub fn web_service(file: &str) -> Option<(String, i32)> {
    const LIKELY: [i32; 12] = [
        80, 8080, 3000, 8000, 5000, 4000, 8888, 9000, 5173, 4200, 8081, 3001,
    ];
    const OTHER: [i32; 14] = [
        22, 25, 53, 443, 465, 587, 1433, 3306, 5432, 5672, 6379, 9042, 11211, 27017,
    ];
    let mut yaml: Yaml = serde_yaml_ng::from_str(file).ok()?;
    yaml.apply_merge().ok()?;
    let mut found: Vec<(usize, String, i32)> = Vec::new();
    for (name, service) in yaml.get("services")?.as_mapping()? {
        let list = |key: &str| service.get(key).and_then(Yaml::as_sequence);
        for port in list("ports").into_iter().chain(list("expose")).flatten() {
            let number = match port {
                Yaml::Number(n) => n.as_i64(),
                Yaml::String(s) if s.ends_with("/udp") => None,
                Yaml::String(s) => s.trim_end_matches("/tcp").rsplit(':').next()?.parse().ok(),
                v => v.get("target").and_then(Yaml::as_i64),
            };
            let Some(port) = number.and_then(|n| i32::try_from(n).ok()) else {
                continue;
            };
            if (1..=65535).contains(&port) && !OTHER.contains(&port) {
                let rank = LIKELY
                    .iter()
                    .position(|p| *p == port)
                    .unwrap_or(LIKELY.len());
                found.push((rank, name.as_str()?.into(), port));
            }
        }
    }
    found.sort_by_key(|(rank, ..)| *rank);
    found.into_iter().next().map(|(_, name, port)| (name, port))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHOP: &str = "services:
  web:
    image: ghcr.io/acme/shop:2
    ports:
      - \"80:8080\"
      - 9443:443
    volumes:
      - ./data:/data
      - \"./uploads/files:/up\"
      - other:/x
  db:
    image: postgres:16
    ports: [\"5432:5432\"]
volumes:
  other:
";

    fn output(files: &[(&str, &str)], others: &[&str]) -> String {
        let list: String = files.iter().map(|(p, _)| format!("abc\t{p}\n")).collect();
        let data: String = files
            .iter()
            .map(|(_, d)| format!("abc blob {}\n{d}\n", d.len()))
            .collect();
        let all: Vec<_> = files
            .iter()
            .map(|(p, _)| *p)
            .chain(others.iter().copied())
            .collect();
        format!("{list}\n{}\n{}\n", STANDARD.encode(data), all.join("\n"))
    }

    #[test]
    fn reads_a_repository_of_folders() {
        let build = "services:\n  api:\n    build: ./api\n    ports: ['5000:5000']\n    volumes: ['./store:/s']\n";
        let text = output(
            &[
                ("shop/compose.yaml", SHOP),
                (
                    "shop/README.md",
                    "# Shop\n[![x](y)](z)\n\nA small **shop** for [every](https://x.y) kind of thing.\n",
                ),
                ("shop/.env.example", "KEY=value\r\n"),
                ("apps/api-demo/docker-compose.yml", build),
                ("broken/compose.yaml", "services: ["),
            ],
            &["apps/api-demo/api/Dockerfile"],
        );
        let list = collect(&text, "stacks", "").unwrap();
        let names: Vec<_> = list.iter().map(|t| t.slug.as_str()).collect();
        assert_eq!(names, ["api-demo", "shop"]);

        let api = &list[0];
        assert!(api.repository && api.changed);
        assert_eq!(api.path, "apps/api-demo/docker-compose.yml");
        assert!(api.file.contains("../../../files/store:/s"), "{}", api.file);
        assert_eq!(api.entry["name"], "Api Demo");

        let shop = &list[1];
        assert!(!shop.repository);
        assert_eq!(shop.env, "KEY=value\n");
        assert_eq!(
            shop.entry["description"],
            "A small shop for every kind of thing."
        );
        assert_eq!(shop.entry["tags"], json!(["shop", "postgres"]));
        for part in [
            "- \"8080\"",
            "- 9443:443",
            "- ../files/data:/data",
            "- \"../files/uploads/files:/up\"",
            "- other:/x",
        ] {
            assert!(shop.file.contains(part), "{part} is not in {}", shop.file);
        }
        assert_eq!(web_service(&shop.file), Some(("web".into(), 8080)));

        let one = collect(&text, "stacks", "apps").unwrap();
        assert_eq!(one.len(), 1);
    }

    #[test]
    fn reads_the_form_of_the_catalog() {
        let config = "[variables]\n[config]\nenv = []\n";
        let compose = "services:\n  a:\n    image: ackee\n    volumes: ['../files/x:/x']\n";
        let text = output(
            &[
                (
                    "meta.json",
                    r#"[{"id":"ackee","name":"Ackee","description":"Counts","tags":["stats"],"logo":"a.svg","links":{"docs":"https://a.b"}}]"#,
                ),
                ("blueprints/ackee/docker-compose.yml", compose),
                ("blueprints/ackee/template.toml", config),
                (
                    "blueprints/ackee/a.svg",
                    "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
                ),
            ],
            &[],
        );
        let list = collect(&text, "templates", "").unwrap();
        assert_eq!(list.len(), 1);
        let t = &list[0];
        assert_eq!(
            (t.slug.as_str(), t.repository, t.changed),
            ("ackee", false, false)
        );
        assert_eq!(t.entry["name"], "Ackee");
        assert_eq!(t.config.as_deref(), Some(config));
        assert!(t.logo.as_deref().unwrap().starts_with("data:image/svg+xml"));
    }

    #[test]
    fn stays_inside_the_repository() {
        let paths = BTreeSet::new();
        let file =
            |source: &str| format!("services:\n  a:\n    image: x\n    volumes: ['{source}:/x']\n");
        assert!(look(&file("../../../etc"), "a", &paths, false).is_none());
        assert!(look(&file("/srv/x"), "a", &paths, false).is_some());
        assert!(look("a: b", "", &paths, false).is_none());
    }

    #[test]
    fn tells_sites_from_repositories() {
        for url in [
            "https://github.com/a/b",
            "git@x.y:a/b.git",
            "https://x.y/a/b.git",
        ] {
            assert!(!may_be_site(url), "{url}");
        }
        assert!(may_be_site("https://templates.example.com"));
        assert_eq!(
            clean_base("https://t.example.com/meta.json").unwrap(),
            "https://t.example.com"
        );
        assert!(clean_base("file:///etc").is_err());
    }

    #[test]
    fn blocks_ssrf_template_urls() {
        for blocked in [
            "file:///etc/passwd",
            "ftp://templates.example.com",
            "http://localhost",
            "http://localhost:3000",
            "http://sub.localhost",
            "http://LOCALHOST.",
            "http://metadata.google.internal",
            "http://host.docker.internal",
            "http://printer.local",
            "http://postgres:5432",
            "http://127.0.0.1",
            "http://127.0.0.1:8080",
            "http://127.1",
            "http://2130706433",
            "http://0x7f000001",
            "http://0.0.0.0",
            "http://10.0.0.1",
            "http://172.16.0.1",
            "http://172.31.255.254",
            "http://192.168.1.1",
            "http://169.254.169.254/latest/meta-data",
            "http://100.100.100.200",
            "http://168.63.129.16",
            "http://[::1]",
            "http://[::]",
            "http://[::ffff:127.0.0.1]",
            "http://[::ffff:169.254.169.254]",
            "http://[fc00::1]",
            "http://[fd00:ec2::254]",
            "http://[fe80::1]",
            "https://user:pass@templates.example.com",
        ] {
            assert!(clean_base(blocked).is_err(), "clean_base allowed {blocked}");
            assert!(
                check_source_url(blocked).is_err(),
                "check_source_url allowed {blocked}"
            );
        }
        assert!(check_source_url("git@127.0.0.1:a/b.git").is_err());
        assert!(check_source_url("git@localhost:a/b.git").is_err());
        assert!(check_source_url("ssh://169.254.169.254/a/b").is_err());

        for allowed in [
            "https://templates.dokploy.com",
            "https://templates.example.com/catalog",
            "http://1.1.1.1/templates",
            "http://[2606:4700:4700::1111]/templates",
        ] {
            assert!(clean_base(allowed).is_ok(), "clean_base blocked {allowed}");
            assert!(
                check_source_url(allowed).is_ok(),
                "check_source_url blocked {allowed}"
            );
        }
        assert!(check_source_url("git@github.com:org/repo.git").is_ok());
    }

    #[test]
    fn the_script_is_valid_shell() {
        let source = Repository {
            url: "https://github.com/a/b".into(),
            branch: "main".into(),
            folder: String::new(),
            submodules: false,
            access: Access::Open,
        };
        let script = read_script(&source).unwrap();
        let ok = std::process::Command::new("sh")
            .args(["-n", "-c", &script])
            .status()
            .unwrap();
        assert!(ok.success());
    }
}
