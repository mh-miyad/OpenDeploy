//! Updates of OpenDeploy itself from the releases of its repository.

use std::cmp::Reverse;
use std::io::Write;
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use anyhow::Context;
use axum::Form;
use axum::extract::State;
use axum::response::Redirect;
use flate2::write::GzDecoder;
use maud::{Html, html};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

use crate::access::Actor;
use crate::error::{AppError, AppResult, bad};
use crate::jobs;
use crate::self_backup::{Database, owner_only, start_again};
use crate::swarm;
use crate::uploads::Temporary;
use crate::util::{quote, random};
use crate::{App, servers, ui};

/// The release workflow sets both.
pub const VERSION: &str = match option_env!("OPENDEPLOY_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};
const REPOSITORY: Option<&str> = option_env!("OPENDEPLOY_REPOSITORY");

const TAG: &str = "v";
const SUMS: &str = "SHA256SUMS";
const MAX_SIZE: usize = 512 << 20;
/// Not in /etc/dokploy, where every backup would carry it.
const BEFORE: &str = "/var/lib/opendeploy/before-update";

#[derive(Deserialize)]
struct Asset {
    name: String,
    #[serde(rename = "browser_download_url")]
    url: String,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<Asset>,
}

type Number = (u32, u32, u32);

fn number(version: &str) -> Option<Number> {
    let mut parts = version.split('.').map(|p| p.parse().ok());
    let number = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(number)
}

impl Release {
    fn version(&self) -> &str {
        self.tag_name.strip_prefix(TAG).unwrap_or("")
    }

    fn asset(&self, name: &str) -> Option<&str> {
        let asset = self.assets.iter().find(|a| a.name == name);
        asset.map(|a| a.url.as_str())
    }
}

fn file_name() -> String {
    format!("opendeploy-{}-linux", std::env::consts::ARCH)
}

/// The releases that are newer than `current` and have a program for this machine, newest first.
fn newer(releases: Vec<Release>, current: &str) -> Vec<Release> {
    let Some(current) = number(current) else {
        return Vec::new();
    };
    let mut found: Vec<_> = releases
        .into_iter()
        .filter(|r| !r.draft && !r.prerelease)
        .filter(|r| r.asset(&file_name()).is_some() && r.asset(SUMS).is_some())
        .filter_map(|r| Some((number(r.version())?, r)))
        .filter(|(number, _)| *number > current)
        .collect();
    found.sort_by_key(|(number, _)| Reverse(*number));
    found.into_iter().map(|(_, r)| r).collect()
}

/// The sum that belongs to a file, from lines as `sha256sum` writes them.
fn sum_of<'a>(sums: &'a str, file: &str) -> Option<&'a str> {
    sums.lines().find_map(|line| {
        let (sum, name) = line.split_once(char::is_whitespace)?;
        (name.trim_start().trim_start_matches('*') == file).then_some(sum)
    })
}

fn set(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

fn repository() -> Option<String> {
    set("OPENDEPLOY_REPOSITORY").or(REPOSITORY.map(String::from))
}

fn address() -> AppResult<String> {
    if let Some(url) = set("UPDATE_URL") {
        return Ok(url);
    }
    match repository() {
        Some(repository) => Ok(format!(
            "https://api.github.com/repos/{repository}/releases?per_page=50"
        )),
        None => bad(
            "This program was built from source, so it does not know where its releases are. Set OPENDEPLOY_REPOSITORY, such as owner/opendeploy, to look for updates.",
        ),
    }
}

fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("opendeploy")
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(60))
        .build()
}

async fn fetch(url: &str) -> AppResult<Vec<u8>> {
    let load = async {
        let mut response = client()?.get(url).send().await?.error_for_status()?;
        let mut data = Vec::new();
        while let Some(piece) = response.chunk().await? {
            data.extend_from_slice(&piece);
            anyhow::ensure!(data.len() <= MAX_SIZE, "the answer is too large");
        }
        anyhow::Ok(data)
    };
    load.await
        .map_err(|e| AppError::Remote(format!("The releases could not be loaded: {e:#}")))
}

fn damaged(e: std::io::Error) -> AppError {
    AppError::Remote(format!(
        "The download is damaged, so nothing was changed: {e}"
    ))
}

struct Staged {
    version: String,
    sum: String,
    file: Temporary,
}

static STAGED: Mutex<Option<Staged>> = Mutex::new(None);

async fn sha256_file(path: &Path) -> AppResult<String> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

async fn download_verified(
    release: &Release,
    progress: Option<&mpsc::Sender<Value>>,
) -> AppResult<(Temporary, String)> {
    let name = file_name();
    let version = release.version();
    let url = |n: &str| release.asset(n).map(str::to_string).unwrap_or_default();
    let packed = release.asset(&format!("{name}.gz")).map(str::to_string);
    let mut unpack = packed.is_some().then(|| GzDecoder::new(Vec::new()));
    let from = packed.unwrap_or_else(|| url(&name));
    let report = |status: String, downloaded: u64, total: u64, done: u32| {
        let progress = progress.cloned();
        async move {
            if let Some(tx) = progress
                && tx
                    .send(json!({
                        "type": "progress",
                        "progress": {
                            "status": status,
                            "downloadedBytes": downloaded,
                            "totalBytes": total,
                            "layersDone": done,
                            "layersTotal": 2,
                        }
                    }))
                    .await
                    .is_err()
            {
                return bad("Download cancelled.");
            }
            Ok(())
        }
    };
    report(format!("Fetching checksums for {version}"), 0, 0, 0).await?;
    let sums = fetch(&url(SUMS)).await?;
    let sums_text = String::from_utf8_lossy(&sums);
    let Some(expected) = sum_of(&sums_text, &name).map(str::to_string) else {
        return bad("The download does not match its checksum, so nothing was changed.");
    };
    let mut response = async { client()?.get(from).send().await?.error_for_status() }
        .await
        .map_err(|e| AppError::Remote(format!("The release could not be downloaded: {e:#}")))?;
    let total = response.content_length().unwrap_or(0);
    report(format!("Downloading OpenDeploy {version}"), 0, total, 1).await?;

    let path = std::env::temp_dir().join(format!("opendeploy-update-{}", random(20)));
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create_new(true).mode(0o600);
    let mut file = options.open(&path).await?;
    let temp = Temporary(path);

    let mut hasher = Sha256::new();
    let (mut downloaded, mut size) = (0u64, 0u64);
    let mut last_report = Instant::now();
    while let Some(piece) = response
        .chunk()
        .await
        .map_err(|e| AppError::Remote(format!("The release could not be downloaded: {e:#}")))?
    {
        downloaded += piece.len() as u64;
        let piece = match &mut unpack {
            Some(unpack) => {
                unpack.write_all(&piece).map_err(damaged)?;
                std::mem::take(unpack.get_mut())
            }
            None => piece.into(),
        };
        size += piece.len() as u64;
        if size > MAX_SIZE as u64 {
            return Err(AppError::Remote(
                "The release could not be downloaded: the answer is too large".into(),
            ));
        }
        file.write_all(&piece).await?;
        hasher.update(&piece);
        if last_report.elapsed() >= Duration::from_millis(200) {
            report(
                format!("Downloading OpenDeploy {version}"),
                downloaded,
                total,
                1,
            )
            .await?;
            last_report = Instant::now();
        }
    }
    if let Some(mut unpack) = unpack {
        unpack.try_finish().map_err(damaged)?;
        file.write_all(unpack.get_ref()).await?;
        hasher.update(unpack.get_ref());
    }
    file.flush().await?;
    drop(file);

    let sum = hex::encode(hasher.finalize());
    if sum != expected {
        return bad("The download does not match its checksum, so nothing was changed.");
    }
    report(
        format!("Ready to install {version}"),
        downloaded,
        total.max(downloaded),
        2,
    )
    .await?;
    Ok((temp, sum))
}

/// Stages the release binary before `run` so the update modal can stream progress before restarting.
pub async fn pull(app: &App, actor: &Actor, progress: mpsc::Sender<Value>) -> AppResult<String> {
    if !actor.is_admin() || !actor.first {
        return Err(AppError::Forbidden(
            "This concerns OpenDeploy as a whole, with every organization in it, so only its owner can do it.",
        ));
    }
    if !crate::exec::has_machine() {
        return bad(
            "OpenDeploy is running inside a container, so in-panel updates are unavailable here. Pull the newer image instead.",
        );
    }
    let own = std::env::current_exe().context("this program cannot find its own file")?;
    if !own.exists() {
        return bad("The file of this program was replaced. Restart OpenDeploy first.");
    }
    if !app.jobs.lock().unwrap().is_empty() {
        return bad(
            "Something is still running. Wait until it has finished, because OpenDeploy starts again during the update.",
        );
    }
    let _ = progress
        .send(json!({
            "type": "progress",
            "progress": {
                "status": "Checking latest release",
                "downloadedBytes": 0,
                "totalBytes": 0,
                "layersDone": 0,
                "layersTotal": 2,
            }
        }))
        .await;
    let Some(release) = releases().await?.into_iter().next() else {
        return bad("No update available.");
    };
    let version = release.version().to_string();
    let already = {
        let guard = STAGED.lock().unwrap_or_else(PoisonError::into_inner);
        guard
            .as_ref()
            .filter(|s| s.version == version)
            .map(|s| (s.file.0.clone(), s.sum.clone()))
    };
    if let Some((path, sum)) = already
        && let Ok(meta) = tokio::fs::metadata(&path).await
        && sha256_file(&path).await.ok().as_deref() == Some(sum.as_str())
    {
        let size = meta.len();
        let _ = progress
            .send(json!({
                "type": "progress",
                "progress": {
                    "status": format!("Ready to install {version}"),
                    "downloadedBytes": size,
                    "totalBytes": size,
                    "layersDone": 2,
                    "layersTotal": 2,
                }
            }))
            .await;
        return Ok(version);
    }
    let (file, sum) = download_verified(&release, Some(&progress)).await?;
    *STAGED.lock().unwrap_or_else(PoisonError::into_inner) = Some(Staged {
        version: version.clone(),
        sum,
        file,
    });
    Ok(version)
}

pub async fn reload(app: &App, actor: &Actor) -> AppResult<Value> {
    if !actor.is_admin() || !actor.first {
        return Err(AppError::Forbidden(
            "Only owners and admins can reload OpenDeploy.",
        ));
    }
    if !crate::exec::has_machine() {
        return bad(
            "OpenDeploy is running inside a container, so it cannot reload itself from here. Restart the container instead.",
        );
    }
    if !app.jobs.lock().unwrap().is_empty() {
        return bad(
            "Something is still running. Wait until it has finished before reloading OpenDeploy.",
        );
    }
    let lock = swarm::lock(app, "reload:opendeploy")?;
    let (_, target) = servers::open(app, actor, "local").await?;
    tokio::spawn(async move {
        let _lock = lock;
        // Give Axum time to flush the response before systemd stops this process.
        tokio::time::sleep(Duration::from_secs(1)).await;
        let restarted = target
            .root(
                "systemctl is-active --quiet opendeploy && systemctl --no-block restart opendeploy",
            )
            .await
            .is_ok_and(|out| out.code == 0);
        if !restarted {
            let err = start_again(None);
            tracing::error!("{err:#}");
        }
    });
    Ok(true.into())
}

async fn releases() -> AppResult<Vec<Release>> {
    let releases = match fetch(&address()?).await {
        Ok(data) => serde_json::from_slice(&data)
            .map_err(|e| AppError::Remote(format!("The list of releases is not valid: {e}")))?,
        Err(e) => vec![latest().await.ok_or(e)?],
    };
    Ok(newer(releases, VERSION))
}

/// GitHub gives its list only 60 times an hour to one address, which many homes may share. The link to the
/// newest release has no such limit, but it does not tell which files there are.
async fn latest() -> Option<Release> {
    if set("UPDATE_URL").is_some() {
        return None;
    }
    let home = format!("https://github.com/{}/releases", repository()?);
    let request = client().ok()?.head(format!("{home}/latest"));
    let page = request.send().await.ok()?.error_for_status().ok()?;
    let tag = page.url().path_segments()?.next_back()?.to_string();
    number(tag.strip_prefix(TAG)?)?;
    Some(named(&home, tag))
}

fn named(home: &str, tag_name: String) -> Release {
    let asset = |name: String| Asset {
        url: format!("{home}/download/{tag_name}/{name}"),
        name,
    };
    Release {
        assets: vec![asset(file_name()), asset(SUMS.into())],
        tag_name,
        draft: false,
        prerelease: false,
        body: None,
        published_at: None,
    }
}

pub async fn page(State(_): State<App>, actor: Actor) -> AppResult<Html> {
    owner_only(&actor)?;
    let found = releases().await;
    Ok(ui::page(
        &actor,
        "Update OpenDeploy",
        html! {
            p { "This is version " strong { (VERSION) } "." }
            @match &found {
                Err(e) => p.error { (match e { AppError::BadRequest(m) | AppError::Remote(m) => m.as_str(), _ => "The releases could not be loaded." }) },
                Ok(found) if found.is_empty() => p { "There is no newer version." },
                Ok(found) => {
                    p.muted { "OpenDeploy starts again during the update and does not answer for a few seconds. Your services keep running. The program and the database from before are kept in " code { (BEFORE) } "." }
                    @for (i, r) in found.iter().enumerate() {
                        h2 { "Version " (r.version()) }
                        @if let Some(day) = r.published_at.as_deref().and_then(|t| t.get(..10)) { p.muted { "From " (day) } }
                        @if let Some(text) = r.body.as_deref().filter(|t| !t.trim().is_empty()) { pre.log { (text) } }
                        @if i == 0 {
                            (ui::action("/opendeploy-update", &format!("Update to {}", r.version()), Some("Update OpenDeploy now?"), &[("version", r.version())]))
                        }
                    }
                }
            }
        },
    ))
}

/// The last answer, and until when it counts.
static LAST: Mutex<Option<(Instant, Option<String>)>> = Mutex::new(None);
/// Every open page asks once a minute.
const KEEP: Duration = Duration::from_secs(50);
/// GitHub gives its list only 60 times an hour to one address.
const KEEP_LIST: Duration = Duration::from_secs(900);

/// Only a check that a person asked for says what went wrong.
pub async fn data(actor: &Actor, manual: bool) -> AppResult<Value> {
    owner_only(actor)?;
    let answer = |latest: Option<String>| json!({"latestVersion": latest, "updateAvailable": latest.is_some()});
    // A program that was built from source has no releases.
    if address().is_err() {
        return Ok(answer(None));
    }
    let last = LAST.lock().unwrap_or_else(PoisonError::into_inner).clone();
    if let Some((_, latest)) = last.filter(|(until, _)| !manual && Instant::now() < *until) {
        return Ok(answer(latest));
    }
    let quick = if manual { None } else { latest().await };
    let limited = quick.is_none() && !manual && set("UPDATE_URL").is_none();
    let found = match quick {
        Some(release) => newer(vec![release], VERSION),
        None => match releases().await {
            Ok(found) => found,
            Err(e) if manual => return Err(e),
            Err(_) => Vec::new(),
        },
    };
    let latest = found.first().map(|r| r.version().to_string());
    let until = Instant::now() + if limited { KEEP_LIST } else { KEEP };
    *LAST.lock().unwrap_or_else(PoisonError::into_inner) = Some((until, latest.clone()));
    Ok(answer(latest))
}

#[derive(Deserialize)]
pub struct Start {
    version: String,
}

pub async fn start(
    State(app): State<App>,
    actor: Actor,
    Form(i): Form<Start>,
) -> AppResult<Redirect> {
    Ok(Redirect::to(&run(&app, &actor, Some(&i.version)).await?))
}

pub async fn run(app: &App, actor: &Actor, version: Option<&str>) -> AppResult<String> {
    owner_only(actor)?;
    let release = releases()
        .await?
        .into_iter()
        .find(|r| version.is_none_or(|v| r.version() == v));
    let Some(release) = release else {
        return bad("There is no such newer version.");
    };
    let own = std::env::current_exe().context("this program cannot find its own file")?;
    if !own.exists() {
        return bad("The file of this program was replaced. Restart OpenDeploy first.");
    }
    if !app.jobs.lock().unwrap().is_empty() {
        return bad(
            "Something is still running. Wait until it has finished, because OpenDeploy starts again during the update.",
        );
    }
    let lock = swarm::lock(app, "backup:dokploy")?;
    let db = Database::new(app).await?;
    let (_, target) = servers::open(app, actor, "local").await?;
    let state = app.clone();
    let title = format!("Update OpenDeploy to {}", release.version());
    let page_shows_log = version.is_some();
    jobs::spawn(app, actor, title, move |job| async move {
        let _lock = lock;
        let staged = {
            let mut guard = STAGED.lock().unwrap_or_else(PoisonError::into_inner);
            match guard.as_ref().is_some_and(|s| s.version == release.version()) {
                true => guard.take(),
                false => None,
            }
        };
        let downloaded = match staged {
            Some(staged)
                if sha256_file(&staged.file.0).await.ok().as_deref()
                    == Some(staged.sum.as_str()) =>
            {
                job.line(&format!("Using downloaded version {}.", release.version()));
                staged.file
            }
            _ => {
                job.line(&format!("Downloading version {}.", release.version()));
                download_verified(&release, None).await?.0
            }
        };

        let own = own.display().to_string();
        let new = format!("{own}.new");
        let prepare = format!(
            "set -e
trap 'rm -f {new}' EXIT
install -m 755 {from} {new}
[ \"$({new} version)\" = {version} ] || {{ echo 'The new program does not run on this machine.' >&2; exit 1; }}
{client}echo 'Keeping the program and the database from before.'
mkdir -p {BEFORE}; chmod 700 {BEFORE}
pg pg_dump -Fc --no-password {database} </dev/null >{BEFORE}/database.dump.part
mv {BEFORE}/database.dump.part {BEFORE}/database.dump
cp {own} {BEFORE}/opendeploy
trap - EXIT",
            new = quote(&new),
            own = quote(&own),
            from = quote(&downloaded.0.display().to_string()),
            version = quote(release.version()),
            client = db.client(),
            database = quote(&db.name),
        );
        target.root_secret_job(&prepare, &job).await?;
        if state.jobs.lock().unwrap().len() > 1 {
            target.root(&format!("rm -f {}", quote(&new))).await?;
            return bad("Something else was started meanwhile, so nothing was changed. Try again when it has finished.");
        }
        job.line("\nOpenDeploy starts again now. This page is back in a moment.");
        if page_shows_log {
            // Time for that page to fetch the last line.
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
        target
            .root(&format!("mv -f {} {}", quote(&new), quote(&own)))
            .await?
            .ok()?;
        drop(downloaded);
        jobs::finish_early(&state, &job).await?;
        Err(start_again(Some(own.into())).into())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, extra: Value) -> Release {
        let url = "https://example.com/";
        let mut value = json!({"tag_name": tag, "assets": [
            {"name": file_name(), "browser_download_url": url},
            {"name": SUMS, "browser_download_url": url},
        ]});
        for (name, v) in extra.as_object().unwrap() {
            value[name] = v.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn only_newer_releases_for_this_machine_are_offered() {
        let all = vec![
            release("v0.9.0", json!({})),
            release("v0.10.0", json!({"body": null})),
            release("v0.2.0", json!({})),
            release("v0.11.0", json!({"draft": true})),
            release("v0.12.0", json!({"prerelease": true})),
            release("v0.13.0", json!({"assets": []})),
            release("v1.0", json!({})),
        ];
        let found = newer(all, "0.2.0");
        let found: Vec<_> = found.iter().map(Release::version).collect();
        assert_eq!(found, ["0.10.0", "0.9.0"]);
        assert!(number(VERSION).is_some());
    }

    #[test]
    fn the_newest_release_is_known_without_the_list() {
        let release = named("https://example.com/o/r/releases", "v9.0.0".into());
        let program = format!(
            "https://example.com/o/r/releases/download/v9.0.0/{}",
            file_name()
        );
        assert_eq!(release.asset(&file_name()), Some(program.as_str()));
        assert_eq!(newer(vec![release], "0.2.0").len(), 1);
    }

    #[tokio::test]
    async fn a_packed_program_is_checked_after_unpacking() {
        use axum::{Router, routing::get};
        let program = b"a program ".repeat(40_000);
        let sum = hex::encode(Sha256::digest(&program));
        let mut pack = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        pack.write_all(&program).unwrap();
        let packed = pack.finish().unwrap();
        let cut = packed[..packed.len() / 2].to_vec();
        let sums = format!("{sum}  {}\n", file_name());
        let app = Router::new()
            .route("/good", get(move || async { packed }))
            .route("/cut", get(move || async { cut }))
            .route("/sums", get(move || async { sums }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let home = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let release = |path: &str| -> Release {
            serde_json::from_value(json!({"tag_name": "v9.0.0", "assets": [
                {"name": file_name(), "browser_download_url": format!("{home}/nothing")},
                {"name": format!("{}.gz", file_name()), "browser_download_url": format!("{home}/{path}")},
                {"name": SUMS, "browser_download_url": format!("{home}/sums")},
            ]}))
            .unwrap()
        };
        let (file, found) = download_verified(&release("good"), None).await.unwrap();
        assert_eq!(found, sum);
        assert_eq!(std::fs::read(&file.0).unwrap(), program);
        assert!(download_verified(&release("cut"), None).await.is_err());
    }

    #[test]
    fn sums_are_found_by_the_whole_name() {
        let sums = "aa  opendeploy-x86_64-linux.old\nbb  opendeploy-x86_64-linux\ncc *other\n";
        assert_eq!(sum_of(sums, "opendeploy-x86_64-linux"), Some("bb"));
        assert_eq!(sum_of(sums, "other"), Some("cc"));
        assert_eq!(sum_of(sums, "nothing"), None);
    }
}
