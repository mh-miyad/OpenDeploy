//! The file manager: folders of servers and S3 buckets side by side.

use std::collections::HashSet;

use axum::Json;
use axum::body::Body;
use serde_json::{Value, json};

use super::*;
use crate::api;
use crate::jobs::{self, Job};
use crate::runs;
use crate::storage::{self, Storage};
use crate::transfer::pipe;
use crate::util::now_iso;

const MOST_ENTRIES: usize = 5000;
/// What a bucket is called inside the commands of a transfer.
const A: &str = "a";
const B: &str = "b";

fn admin_only(actor: &Actor) -> AppResult<()> {
    if actor.is_admin() {
        return Ok(());
    }
    Err(AppError::Forbidden(
        "Only administrators can use the file manager.",
    ))
}

/// A folder tree: that of a server or of a bucket.
enum Root {
    Server(Place),
    Bucket(Bucket),
}

struct Bucket {
    storage: Storage,
    /// The machine that talks to the bucket.
    helper: Arc<Target>,
    path: String,
}

impl Bucket {
    /// Keys have no slash in front.
    fn key(&self) -> &str {
        self.path.trim_start_matches('/')
    }

    /// A script in which `rclone` knows this bucket as `a:`.
    async fn run(&self, script: &str) -> AppResult<String> {
        let script = format!("{}{script}", storage::remotes(&[(A, &self.storage)], None)?);
        self.helper.root_secret(&script).await?.ok()
    }

    fn at(&self, path: &str) -> String {
        quote(&self.storage.remote(A, path.trim_start_matches('/')))
    }
}

/// The machine for work that only concerns buckets.
async fn helper(app: &App, actor: &Actor) -> AppResult<Target> {
    if actor.local {
        return Ok(servers::reach(app, actor, "local").await?.1);
    }
    let Some((id, _)) = servers::options(app, actor).await?.into_iter().next() else {
        return bad("Connect a server first. It is needed to reach the bucket.");
    };
    Ok(servers::reach(app, actor, &id).await?.1)
}

impl Root {
    async fn open(app: &App, actor: &Actor, place: &str, path: &str) -> AppResult<Self> {
        admin_only(actor)?;
        let path = normal(path)?;
        match place.split_once(':') {
            Some(("server", id)) => {
                let at = At {
                    container: String::new(),
                    path,
                };
                Ok(Self::Server(Place::open(app, actor, id, &at).await?))
            }
            Some(("bucket", id)) => Ok(Self::Bucket(Bucket {
                storage: storage::load(app, actor, id).await?,
                helper: Arc::new(helper(app, actor).await?),
                path,
            })),
            _ => bad("Choose a server or a bucket."),
        }
    }

    fn path(&self) -> &str {
        match self {
            Self::Server(place) => &place.path,
            Self::Bucket(bucket) => &bucket.path,
        }
    }
}

fn protect(path: &str) -> AppResult<()> {
    if is_protected(path) {
        return bad("Folders at the top level of a server are not changed here.");
    }
    Ok(())
}

pub async fn places(app: &App, actor: &Actor) -> AppResult<Value> {
    admin_only(actor)?;
    let mut servers: Vec<Value> = Vec::new();
    if actor.local {
        servers.push(json!({"id": "server:local", "name": "This server"}));
    }
    for (id, name) in servers::options(app, actor).await? {
        if id != "local" {
            servers.push(json!({"id": format!("server:{id}"), "name": name}));
        }
    }
    let buckets: Vec<Value> = storage::options(app, actor)
        .await?
        .into_iter()
        .map(|(id, name)| json!({"id": format!("bucket:{id}"), "name": name}))
        .collect();
    Ok(json!({"servers": servers, "buckets": buckets}))
}

pub async fn list(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let mut entries: Vec<Value> = match &root {
        Root::Server(place) => match inspect(place).await? {
            (_, Shown::Folder(list)) => list
                .into_iter()
                .map(|e| {
                    json!({
                        "name": e.name, "isFolder": e.kind == FOLDER, "isLink": e.kind == LINK, "size": e.size,
                        "modified": e.modified, "mode": e.mode, "owner": e.owner,
                    })
                })
                .collect(),
            _ => return bad("This is not a folder."),
        },
        Root::Bucket(bucket) => {
            let folder = match bucket.key() {
                "" => String::new(),
                key => format!("{key}/"),
            };
            let out = bucket
                .run(&format!(
                    "rclone lsjson --no-mimetype --use-server-modtime {} </dev/null",
                    bucket.at(&folder)
                ))
                .await?;
            let found: Vec<Value> = serde_json::from_str(&out).unwrap_or_default();
            let mut list: Vec<Value> = found
                .iter()
                .map(|e| {
                    let time = e["ModTime"]
                        .as_str()
                        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok());
                    json!({
                        "name": e["Name"], "isFolder": e["IsDir"], "isLink": false,
                        "size": e["Size"].as_i64().unwrap_or(0).max(0),
                        // Folders of a bucket have no time of their own.
                        "modified": time.filter(|_| e["IsDir"] != true).map(|t| t.timestamp()),
                    })
                })
                .collect();
            list.sort_by_cached_key(|e| {
                let name = e["name"].as_str().unwrap_or("").to_lowercase();
                (e["isFolder"] != true, name)
            });
            list
        }
    };
    let total = entries.len();
    entries.truncate(MOST_ENTRIES);
    Ok(json!({"path": root.path(), "entries": entries, "total": total}))
}

pub async fn read(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let content = match &root {
        Root::Server(place) => match inspect(place).await? {
            (_, Shown::File(content)) => content,
            _ => return bad("This is not a file."),
        },
        Root::Bucket(bucket) => {
            let from = bucket.at(&bucket.path);
            let out = bucket
                .run(&format!(
                    "size=$(rclone lsjson --stat {from} </dev/null | sed -n 's/.*\"Size\": *\\([0-9]*\\).*/\\1/p')
[ -n \"$size\" ] || {{ echo 'This file was not found.' >&2; exit 1; }}
[ \"$size\" -gt {EDIT_LIMIT} ] || rclone cat {from} </dev/null | base64; echo \"=$size\""
                ))
                .await?;
            let (data, size) = out.rsplit_once('=').unwrap_or((&out, "0"));
            let small = size.trim().parse::<u64>().is_ok_and(|s| s <= EDIT_LIMIT);
            let data: String = data.split_whitespace().collect();
            small.then(|| STANDARD.decode(data).ok()).flatten()
        }
    };
    Ok(match content {
        None => json!({"content": null, "reason": "The file is larger than 512 KB."}),
        Some(bytes) => match String::from_utf8(bytes) {
            Ok(text) if !text.contains('\0') => {
                json!({"content": text, "version": version(text.as_bytes())})
            }
            _ => json!({"content": null, "reason": "This is not a text file."}),
        },
    })
}

fn version(content: &[u8]) -> String {
    hex::encode(Sha256::digest(content))
}

pub async fn write(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let content = i.text("content");
    if content.len() as u64 > EDIT_LIMIT {
        return bad("The file is too large. The limit is 512 KB.");
    }
    let known = i.text("version");
    if !known.is_empty() && read(app, actor, i).await?["version"] != known.as_str() {
        return bad("Somebody else has changed this file since you opened it. Open it again.");
    }
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let path = root.path().to_string();
    let pieces = futures_util::stream::iter([Ok(Bytes::from(content.clone()))]);
    save(at_parent(root)?, base_name(&path), true, pieces).await?;
    Ok(json!({"version": version(content.as_bytes())}))
}

/// The folder of a path, to put a file there.
fn at_parent(mut root: Root) -> AppResult<Root> {
    let path = match &mut root {
        Root::Server(place) => &mut place.path,
        Root::Bucket(bucket) => &mut bucket.path,
    };
    if path == "/" {
        return bad("Enter a file name.");
    }
    *path = parent(path).to_string();
    Ok(root)
}

async fn save(
    root: Root,
    name: &str,
    replace: bool,
    pieces: impl Stream<Item = AppResult<Bytes>>,
) -> AppResult<()> {
    let bucket = match &root {
        Root::Server(place) => return store(place, name, replace, pieces).await,
        Root::Bucket(bucket) => bucket,
    };
    let path = join(&bucket.path, check_name(name)?);
    if !replace && !bucket.taken(std::slice::from_ref(&path)).await?.is_empty() {
        return bad("Something with this name already exists.");
    }
    let mut session = bucket
        .start(&format!("rclone rcat {}", bucket.at(&path)))
        .await?;
    let mut alive = true;
    let mut pieces = std::pin::pin!(pieces);
    while alive && let Some(piece) = pieces.next().await {
        alive = session.input.send(Feed::Data(piece?)).await.is_ok();
    }
    let _ = session.input.send(Feed::End).await;
    let mut errors = String::new();
    loop {
        match session.output.recv().await {
            Some(Event::Exit(0)) => return Ok(()),
            Some(Event::Exit(_)) | None => {
                return Err(AppError::Remote(format!(
                    "The upload failed.\n{}",
                    errors.trim()
                )));
            }
            Some(Event::Error(text)) if errors.len() < 4096 => {
                errors += &String::from_utf8_lossy(&text);
            }
            Some(_) => {}
        }
    }
}

impl Bucket {
    /// Starts a command for this bucket. The keys come first on the input, so that they do not show
    /// up in a process list.
    async fn start(&self, command: &str) -> AppResult<Session> {
        let setup = storage::remotes(&[(A, &self.storage)], None)?;
        let command = format!("eval \"$(head -c {})\"; {command}", setup.len());
        let session = self.helper.start(&as_root(&command), None).await?;
        let _ = session.input.send(Feed::Data(setup.into())).await;
        Ok(session)
    }

    async fn download(&self) -> AppResult<Response> {
        let at = self.at(&self.path);
        let found = self
            .run(&format!("rclone lsjson --stat {at} </dev/null"))
            .await?;
        let found: Value = serde_json::from_str(&found).unwrap_or_default();
        let size = found["Size"].as_u64().filter(|_| found["IsDir"] == false);
        if size.is_none() {
            return bad("There is no file at this path.");
        }
        let session = self.start(&format!("rclone cat {at} </dev/null")).await?;
        let _ = session.input.send(Feed::End).await;
        attachment(session, base_name(&self.path), size)
    }

    /// Which of these paths exist.
    async fn taken(&self, paths: &[String]) -> AppResult<Vec<String>> {
        let script: String = paths
            .iter()
            .enumerate()
            .map(|(n, path)| {
                format!(
                    "[ -z \"$(rclone lsf --max-depth 1 {0} </dev/null 2>/dev/null | head -n1)\" ] || echo {n}\n",
                    self.at(path)
                )
            })
            .collect();
        let out = self.run(&script).await?;
        Ok(numbered(&out, paths))
    }
}

fn numbered(out: &str, paths: &[String]) -> Vec<String> {
    out.lines()
        .filter_map(|n| paths.get(n.trim().parse::<usize>().ok()?).cloned())
        .collect()
}

async fn taken(root: &Root, paths: &[String]) -> AppResult<Vec<String>> {
    match root {
        Root::Bucket(bucket) => bucket.taken(paths).await,
        Root::Server(place) => {
            let script: String = paths
                .iter()
                .enumerate()
                .map(|(n, p)| {
                    let p = quote(p);
                    format!("if [ -e {p} ] || [ -L {p} ]; then echo {n}; fi\n")
                })
                .collect();
            Ok(numbered(&place.run(&script, Input::None).await?, paths))
        }
    }
}

pub async fn create(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let name = i.text("name");
    let path = join(root.path(), check_name(&name)?);
    if !taken(&root, std::slice::from_ref(&path)).await?.is_empty() {
        return bad("Something with this name already exists.");
    }
    let folder = i.text("kind") == "folder";
    match &root {
        Root::Server(place) => {
            let make = if folder { "mkdir" } else { ": >" };
            let script = format!(
                "p={}; {make} \"$p\" && chown \"$(stat -c %u:%g {})\" \"$p\"",
                quote(&path),
                quote(&place.path)
            );
            place.run(&script, Input::None).await?;
        }
        Root::Bucket(bucket) => {
            // A bucket has no empty folders, except as an object whose name ends in a slash.
            let script = match folder {
                true => format!(
                    "rclone mkdir --s3-directory-markers {} </dev/null",
                    bucket.at(&path)
                ),
                false => format!("rclone touch {} </dev/null", bucket.at(&path)),
            };
            bucket.run(&script).await?;
        }
    }
    Ok(json!({"path": path}))
}

pub async fn rename(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let name = i.text("name");
    let from = root.path().to_string();
    if from == "/" {
        return bad("This cannot be renamed.");
    }
    let to = join(parent(&from), check_name(&name)?);
    if to == from {
        return Ok(json!({"path": to}));
    }
    if !taken(&root, std::slice::from_ref(&to)).await?.is_empty() {
        return bad("Something with this name already exists.");
    }
    match &root {
        Root::Server(place) => {
            protect(&from)?;
            let script = format!("mv -- {} {}", quote(&from), quote(&to));
            place.run(&script, Input::None).await?;
        }
        Root::Bucket(bucket) => {
            bucket
                .run(&format!(
                    "{PUT}put move {} {}",
                    bucket.at(&from),
                    bucket.at(&to)
                ))
                .await?;
        }
    }
    Ok(json!({"path": to}))
}

fn chosen(i: &api::Input) -> AppResult<Vec<String>> {
    let paths: Vec<String> = i
        .list("paths")?
        .iter()
        .map(|p| normal(p))
        .collect::<AppResult<_>>()?;
    if paths.is_empty() || paths.iter().any(|p| p == "/") {
        return bad("Choose files or folders.");
    }
    if paths.len() > 1000 {
        return bad("Choose at most 1000 items at once.");
    }
    Ok(paths)
}

fn describe(paths: &[String]) -> String {
    match paths {
        [one] => base_name(one).to_string(),
        many => format!("{} items", many.len()),
    }
}

fn started(url: &str) -> Value {
    json!({"success": true, "jobId": url.strip_prefix("/jobs/")})
}

pub async fn remove(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), "/").await?;
    let paths = chosen(i)?;
    let title = format!("Delete {}", describe(&paths));
    let url = match root {
        Root::Server(place) => {
            for path in &paths {
                protect(path)?;
            }
            let script = format!("rm -rf -- {}", quoted(&paths));
            jobs::spawn(app, actor, title, move |job| async move {
                place.target.root_job(&script, None, &job).await
            })
            .await?
        }
        Root::Bucket(bucket) => {
            let mut script = storage::remotes(&[(A, &bucket.storage)], None)?;
            script += "set -e\n";
            for path in &paths {
                let at = bucket.at(path);
                script += &format!(
                    "if rclone lsjson --stat {at} </dev/null 2>/dev/null | grep -q '\"IsDir\": *false'; then rclone deletefile {at} </dev/null
else rclone purge --s3-directory-markers {at} </dev/null; fi\n"
                );
            }
            jobs::spawn(app, actor, title, move |job| async move {
                bucket.helper.root_secret_job(&script, &job).await
            })
            .await?
        }
    };
    Ok(started(&url))
}

fn quoted(paths: &[String]) -> String {
    paths.iter().map(|p| quote(p)).collect::<Vec<_>>().join(" ")
}

/// A free name next to an existing one, such as "notes copy 2.txt".
fn copy_name(name: &str, number: usize) -> String {
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem, format!(".{extension}")),
        _ => (name, String::new()),
    };
    match number {
        1 => format!("{stem} copy{extension}"),
        n => format!("{stem} copy {n}{extension}"),
    }
}

/// `put copy a:file b:file` for files and folders alike. `copyto` alone would lose empty folders, and
/// `moveto` would leave the folders behind.
const PUT: &str = r#"put() {
  if rclone lsjson --stat --copy-links "$2" </dev/null | grep -q '"IsDir": *false'; then
    rclone "${1}to" --copy-links "$2" "$3" </dev/null
  else
    [ "$1" = copy ] || set -- "$1" "$2" "$3" --delete-empty-src-dirs
    rclone "$1" --s3-directory-markers --create-empty-src-dirs --copy-links "$2" "$3" ${4:+"$4"} </dev/null
  fi
}
"#;

fn verb(moves: bool) -> &'static str {
    if moves { "move" } else { "copy" }
}

/// Copies or moves files and folders, also between servers and buckets.
pub async fn transfer(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let (from_name, to_name) = (i.text("place"), i.text("toPlace"));
    let from = Root::open(app, actor, &from_name, "/").await?;
    let to = Root::open(app, actor, &to_name, &i.text("toPath")).await?;
    let (moves, replace) = (i.flag("move"), i.flag("replace"));
    let paths = chosen(i)?;
    let folder = to.path().to_string();
    let same = from_name == to_name;
    if let (Root::Server(_), true) = (&from, moves) {
        for path in &paths {
            protect(path)?;
        }
    }
    let mut pairs: Vec<(String, String)> = Vec::new();
    for path in paths {
        if same && (folder == path || folder.starts_with(&format!("{path}/"))) {
            return bad("A folder cannot be put into itself.");
        }
        let target = join(&folder, base_name(&path));
        if same && target == path {
            if moves {
                continue;
            }
            let mut names = (1..100).map(|n| join(&folder, &copy_name(base_name(&path), n)));
            let free = loop {
                let Some(name) = names.next() else {
                    return bad("There are too many copies already.");
                };
                if taken(&to, std::slice::from_ref(&name)).await?.is_empty() {
                    break name;
                }
            };
            pairs.push((path, free));
        } else {
            pairs.push((path, target));
        }
    }
    if pairs.is_empty() {
        return Ok(json!({"success": true, "jobId": null}));
    }
    if !replace {
        let targets: Vec<String> = pairs.iter().map(|(_, to)| to.clone()).collect();
        let conflicts = taken(&to, &targets).await?;
        if !conflicts.is_empty() {
            let names: Vec<&str> = conflicts.iter().map(|p| base_name(p)).collect();
            return Ok(json!({"success": false, "conflicts": names}));
        }
    }
    let names: Vec<String> = pairs.iter().map(|(from, _)| from.clone()).collect();
    let title = format!(
        "{} {} to {folder}",
        if moves { "Move" } else { "Copy" },
        describe(&names)
    );
    let url = jobs::spawn(app, actor, title, move |job| async move {
        for (source, target) in &pairs {
            job.line(source);
            carry(&from, source, &to, target, same, moves, &job).await?;
        }
        job.line("Done.");
        Ok(())
    })
    .await?;
    Ok(started(&url))
}

async fn carry(
    from: &Root,
    source: &str,
    to: &Root,
    target: &str,
    same: bool,
    moves: bool,
    job: &Job,
) -> AppResult<()> {
    match (from, to) {
        (Root::Server(a), Root::Server(_)) if same => {
            let (s, t) = (quote(source), quote(target));
            // `cp` and `mv` would put a folder inside an existing folder instead of replacing it.
            let script = match moves {
                true => format!(
                    "set -e\nif [ -d {t} ] && [ ! -L {t} ]; then cp -a -- {s}/. {t}/; rm -rf -- {s}; else mv -f -- {s} {t}; fi"
                ),
                false => format!(
                    "set -e\nif [ -d {s} ] && [ ! -L {s} ]; then mkdir -p {t}; cp -a -- {s}/. {t}/; else cp -a -- {s} {t}; fi"
                ),
            };
            a.target.root_job(&script, None, job).await
        }
        (Root::Server(a), Root::Server(b)) => {
            let read = format!(
                "tar -C {} -cf - -- {}",
                quote(parent(source)),
                quote(&format!("./{}", base_name(source)))
            );
            let write = format!("tar -C {} -xpf -", quote(parent(target)));
            pipe(&a.target, &read, &b.target, &write, job).await?;
            if moves {
                let script = format!("rm -rf -- {}", quote(source));
                a.target.root_job(&script, None, job).await?;
            }
            Ok(())
        }
        (Root::Server(a), Root::Bucket(b)) => {
            let mut script = storage::remotes(&[(B, &b.storage)], Some(parent(source)))?;
            let at = quote(&b.storage.remote(B, target.trim_start_matches('/')));
            script += &format!(
                "set -e\n{PUT}put copy {} {at}\n",
                quote(&format!("/data/{}", base_name(source)))
            );
            if moves {
                script += &format!("rm -rf -- {}\n", quote(source));
            }
            a.target.root_secret_job(&script, job).await
        }
        (Root::Bucket(a), Root::Server(b)) => {
            let mut script = storage::remotes(&[(A, &a.storage)], Some(parent(target)))?;
            let (action, at) = (verb(moves), a.at(source));
            script += &format!(
                "set -e\n{PUT}put {action} {at} {}\nchown -R \"$(stat -c %u:%g {})\" {}\n",
                quote(&format!("/data/{}", base_name(target))),
                quote(parent(target)),
                quote(target)
            );
            b.target.root_secret_job(&script, job).await
        }
        (Root::Bucket(a), Root::Bucket(b)) => {
            let both = [(A, &a.storage), (B, &b.storage)];
            let mut script = storage::remotes(&both, None)?;
            // Within one bucket the storage can copy by itself, without a download.
            let name = if same { A } else { B };
            let at = quote(&b.storage.remote(name, target.trim_start_matches('/')));
            script += &format!("{PUT}put {} {} {at}\n", verb(moves), a.at(source));
            b.helper.root_secret_job(&script, job).await
        }
    }
}

fn server_only(root: Root) -> AppResult<Place> {
    match root {
        Root::Server(place) => Ok(place),
        Root::Bucket(_) => bad("This works on servers only. Copy the files to a server first."),
    }
}

/// Runs a program that many servers lack from a small image instead of installing it.
fn with_zip(folder: &str, command: &str) -> String {
    let folder = quote(folder);
    format!(
        "if command -v zip >/dev/null && unzip -v >/dev/null 2>&1; then cd {folder} && {command}
else docker image inspect alpine:3 >/dev/null 2>&1 || docker pull -q alpine:3 >/dev/null; docker run --rm -i -v {folder}:/data -w /data alpine:3 sh -c {}; fi",
        quote(&format!(
            "apk add -q --no-progress zip unzip >/dev/null && {command}"
        ))
    )
}

pub async fn compress(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let paths = chosen(i)?;
    let folder = parent(&paths[0]).to_string();
    if paths.iter().any(|p| parent(p) != folder) {
        return bad("Choose items of one folder.");
    }
    let root = Root::open(app, actor, &i.text("place"), &folder).await?;
    let name = i.text("name");
    let file = join(&folder, check_name(name.trim())?);
    if !taken(&root, std::slice::from_ref(&file)).await?.is_empty() {
        return bad("Something with this name already exists.");
    }
    let place = server_only(root)?;
    // With a dot in front, no name can be taken for an option.
    let names: Vec<String> = paths
        .iter()
        .map(|p| format!("./{}", base_name(p)))
        .collect();
    let archive = quote(&format!("./{}", base_name(&file)));
    let pack = if name.ends_with(".zip") {
        with_zip(
            &folder,
            &format!("zip -q -r -y {archive} {}", quoted(&names)),
        )
    } else if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        format!(
            "cd {} && tar -czf {archive} -- {}",
            quote(&folder),
            quoted(&names)
        )
    } else {
        return bad("The name must end in .zip or .tar.gz.");
    };
    let f = quote(&file);
    let script = format!(
        "{{ {pack}\n}} || {{ rm -f {f}; exit 1; }}\nchown \"$(stat -c %u:%g {})\" {f}\necho \"$(du -h {f} | cut -f1) saved.\"",
        quote(&folder)
    );
    let title = format!("Compress {}", describe(&paths));
    let url = jobs::spawn(app, actor, title, move |job| async move {
        place.target.root_job(&script, None, &job).await
    })
    .await?;
    Ok(started(&url))
}

/// The folder an archive is extracted to, and how. `None` if it is not an archive.
fn unpack(name: &str) -> Option<(&str, &'static str)> {
    let lower = name.to_ascii_lowercase();
    let cut = |end: &str| {
        let stem = &name[..name.len() - end.len()];
        (!matches!(stem, "" | "." | "..")).then_some(stem)
    };
    for end in [".tar.gz", ".tgz", ".tar.bz2", ".tar.xz", ".tar.zst", ".tar"] {
        if lower.ends_with(end) && name.len() > end.len() {
            return cut(end).map(|stem| (stem, "tar"));
        }
    }
    if lower.ends_with(".zip") && name.len() > 4 {
        return cut(".zip").map(|stem| (stem, "zip"));
    }
    if lower.ends_with(".gz") && name.len() > 3 {
        return cut(".gz").map(|stem| (stem, "gz"));
    }
    None
}

fn check_archive_path(path: &str, windows_sep: bool) -> AppResult<Vec<&str>> {
    if path.is_empty()
        || path.contains('\0')
        || path.starts_with('/')
        || (windows_sep && path.starts_with('\\'))
    {
        return bad("The archive contains an unsafe path and cannot be extracted.");
    }
    let mut parts = Vec::new();
    let segments: Vec<&str> = if windows_sep {
        path.split(['/', '\\']).collect()
    } else {
        path.split('/').collect()
    };
    for part in segments {
        match part {
            "" | "." => {}
            ".." => {
                return bad("The archive contains an unsafe path and cannot be extracted.");
            }
            part => parts.push(part),
        }
    }
    Ok(parts)
}

fn check_zip_listing(output: &str) -> AppResult<()> {
    let Some((names, details)) = output.split_once('\x1d') else {
        return bad("The archive contents could not be inspected.");
    };
    let mut count = 0usize;
    for line in names.lines() {
        if line.is_empty() {
            return bad("The archive contains an unsafe path and cannot be extracted.");
        }
        check_archive_path(line, true)?;
        count += 1;
    }
    let mut detail_count = 0usize;
    for line in details.lines() {
        if line.is_empty()
            || line.starts_with("Archive:")
            || line.starts_with("Zip file size:")
            || line.contains("bytes uncompressed,")
        {
            continue;
        }
        let Some(mode) = line.split_whitespace().next() else {
            continue;
        };
        let valid_mode = mode.len() >= 7
            && mode.as_bytes()[1..].iter().all(|b| {
                matches!(
                    b,
                    b'r' | b'w' | b'x' | b's' | b't' | b'S' | b'T' | b'a' | b'h' | b'-'
                )
            });
        if !valid_mode {
            return bad("The archive contents could not be inspected.");
        }
        if mode.starts_with('l') {
            return bad("The archive contains symbolic links and cannot be extracted.");
        }
        // Many libraries leave the file type out, which shows as `?` and unpacks as a plain file.
        if !mode.starts_with(['-', 'd', '?']) {
            return bad("The archive contains unsupported special files and cannot be extracted.");
        }
        detail_count += 1;
    }
    if detail_count != count {
        return bad("The archive contents could not be inspected.");
    }
    Ok(())
}

fn tar_fields(line: &str) -> AppResult<(&str, &str)> {
    let mut rest = line;
    let mut cols = [""; 5];
    for col in &mut cols {
        rest = rest.trim_start_matches([' ', '\t']);
        let Some(end) = rest.find([' ', '\t']) else {
            return bad("The archive contents could not be inspected.");
        };
        *col = &rest[..end];
        rest = &rest[end..];
    }
    let mode = cols[0];
    if mode.len() < 10
        || !mode.as_bytes()[1..10]
            .iter()
            .all(|b| matches!(b, b'r' | b'w' | b'x' | b's' | b't' | b'S' | b'T' | b'-'))
    {
        return bad("The archive contents could not be inspected.");
    }
    if !matches!(mode.as_bytes()[0], b'-' | b'd' | b'l' | b'h') {
        return bad("The archive contains unsupported special files and cannot be extracted.");
    }
    let Some(name) = rest.strip_prefix(' ') else {
        return bad("The archive contents could not be inspected.");
    };
    if cols[2].is_empty()
        || !cols[2].bytes().all(|b| b.is_ascii_digit())
        || !cols[3].contains('-')
        || !cols[4].contains(':')
    {
        return bad("The archive contents could not be inspected.");
    }
    Ok((mode, name))
}

fn check_tar_symlink_target(parent_depth: usize, target: &str) -> AppResult<()> {
    if target.is_empty() || target.contains('\0') || target.starts_with('/') {
        return bad("The archive contains a symbolic link pointing outside the target folder.");
    }
    let mut depth = parent_depth;
    let mut descended = false;
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                // Rejecting `..` after any downward segment prevents chaining through a symlink
                // that resolves shallower than its lexical depth.
                if descended || depth == 0 {
                    return bad(
                        "The archive contains a symbolic link pointing outside the target folder.",
                    );
                }
                depth -= 1;
            }
            _ => {
                descended = true;
            }
        }
    }
    Ok(())
}

fn check_tar_listing(output: &str) -> AppResult<()> {
    let mut paths: Vec<Vec<String>> = Vec::new();
    let mut symlinks: HashSet<String> = HashSet::new();
    for line in output.lines() {
        let (mode, rest) = tar_fields(line)?;
        match mode.as_bytes()[0] {
            b'-' | b'd' => {
                let parts = check_archive_path(rest, false)?;
                paths.push(parts.into_iter().map(str::to_string).collect());
            }
            b'l' => {
                if rest.matches(" -> ").count() != 1 {
                    return bad("The archive contains an unsafe symbolic link.");
                }
                let (name, target) = rest.split_once(" -> ").unwrap();
                let parts = check_archive_path(name, false)?;
                if parts.is_empty() {
                    return bad("The archive contains an unsafe symbolic link.");
                }
                check_tar_symlink_target(parts.len() - 1, target)?;
                let normalized: Vec<String> = parts.into_iter().map(str::to_string).collect();
                symlinks.insert(normalized.join("/"));
                paths.push(normalized);
            }
            b'h' => {
                let has_gnu = rest.contains(" link to ");
                let has_busybox = rest.contains(" -> ");
                let (name, target) = match (has_gnu, has_busybox) {
                    (true, false) if rest.matches(" link to ").count() == 1 => {
                        rest.split_once(" link to ").unwrap()
                    }
                    (false, true) if rest.matches(" -> ").count() == 1 => {
                        rest.split_once(" -> ").unwrap()
                    }
                    _ => return bad("The archive contains an unsafe hard link."),
                };
                let parts = check_archive_path(name, false)?;
                let target_parts = check_archive_path(target, false)?;
                if parts.is_empty() || target_parts.is_empty() {
                    return bad("The archive contains an unsafe hard link.");
                }
                paths.push(parts.into_iter().map(str::to_string).collect());
                paths.push(target_parts.into_iter().map(str::to_string).collect());
            }
            _ => {
                return bad(
                    "The archive contains unsupported special files and cannot be extracted.",
                );
            }
        }
    }
    if !symlinks.is_empty() {
        for parts in &paths {
            let mut prefix = String::new();
            for (idx, part) in parts.iter().enumerate() {
                if idx + 1 == parts.len() {
                    break;
                }
                if !prefix.is_empty() {
                    prefix.push('/');
                }
                prefix.push_str(part);
                if symlinks.contains(&prefix) {
                    return bad(
                        "The archive writes through a symbolic link and cannot be extracted.",
                    );
                }
            }
        }
    }
    Ok(())
}

pub async fn extract(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let path = root.path().to_string();
    let Some((stem, kind)) = unpack(base_name(&path)) else {
        return bad(
            "Only .zip, .tar, .tar.gz, .tar.bz2, .tar.xz, .tar.zst and .gz files can be extracted.",
        );
    };
    check_name(stem)?;
    let folder = parent(&path).to_string();
    let target = join(&folder, stem);
    if !taken(&root, std::slice::from_ref(&target))
        .await?
        .is_empty()
    {
        return bad(format!("{stem} already exists. Rename or delete it first."));
    }
    let place = server_only(root)?;
    let archive = quote(&format!("./{}", base_name(&path)));
    let (t, inner) = (quote(&target), quote(&format!("./{stem}")));
    match kind {
        "zip" => {
            let inspect = with_zip(
                &folder,
                &format!("unzip -Z -1 {archive} && printf '\\035' && unzip -Z -s {archive}"),
            );
            let out = place.run(&inspect, Input::None).await?;
            check_zip_listing(&out)?;
        }
        "tar" => {
            let out = place
                .run(&format!("LC_ALL=C tar -tvf {}", quote(&path)), Input::None)
                .await?;
            check_tar_listing(&out)?;
        }
        _ => {}
    }
    let script = match kind {
        "gz" => format!("gzip -dc {} >{t}", quote(&path)),
        "zip" => with_zip(
            &folder,
            &format!("mkdir {inner} && unzip -q {archive} -d {inner}"),
        ),
        _ => format!("mkdir {t} && tar -C {t} -xf {}", quote(&path)),
    };
    let script = format!(
        "{{ {script}\n}} || {{ rm -rf {t}; exit 1; }}\nchown -R \"$(stat -c %u:%g {})\" {t}\necho 'Extracted to {}.'",
        quote(&folder),
        stem.replace('\'', "")
    );
    let title = format!("Extract {}", base_name(&path));
    let url = jobs::spawn(app, actor, title, move |job| async move {
        place.target.root_job(&script, None, &job).await
    })
    .await?;
    Ok(started(&url))
}

pub async fn rights(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let place = server_only(root)?;
    let id = place.view.id.clone();
    for (action, value) in [("chmod", i.text("mode")), ("chown", i.text("owner"))] {
        if value.is_empty() {
            continue;
        }
        let input = ActInput {
            container: String::new(),
            path: place.path.clone(),
            action: action.into(),
            value,
            deep: i.checked("deep").map(Into::into),
        };
        let _ = act(
            State(app.clone()),
            actor.clone(),
            Path(id.clone()),
            Form(input),
        )
        .await?;
    }
    Ok(json!({"success": true}))
}

/// How large a folder is with everything in it.
pub async fn measure(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let out = match &root {
        Root::Server(place) => {
            let p = quote(&place.path);
            let script = format!(
                "echo \"$(du -sxk {p} 2>/dev/null | cut -f1) $(find {p} -xdev -type f 2>/dev/null | wc -l)\""
            );
            let out = place.run(&script, Input::None).await?;
            let (size, count) = out.trim().split_once(' ').unwrap_or_default();
            let size = size.parse::<u64>().unwrap_or(0) * 1024;
            return Ok(json!({"size": size, "files": count.parse::<u64>().unwrap_or(0)}));
        }
        Root::Bucket(bucket) => {
            let script = format!("rclone size --json {} </dev/null", bucket.at(&bucket.path));
            bucket.run(&script).await?
        }
    };
    let v: Value = serde_json::from_str(&out).unwrap_or_default();
    Ok(json!({"size": v["bytes"], "files": v["count"]}))
}

/// Where the browser downloads a file from.
pub async fn link(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    Ok(match root {
        Root::Server(place) => json!({"url": place.url("/download", &place.path)}),
        Root::Bucket(bucket) => {
            json!({"url": storage::link(&bucket.helper, &bucket.storage, bucket.key()).await?})
        }
    })
}

#[derive(Deserialize)]
pub struct Wanted {
    place: String,
    path: String,
}

/// A plain link that starts a download, wherever the file is.
pub async fn fetch(
    State(app): State<App>,
    actor: Actor,
    Query(q): Query<Wanted>,
) -> AppResult<Response> {
    // A bucket without HTTPS is often one that only the server can reach.
    if let Root::Bucket(bucket) = Root::open(&app, &actor, &q.place, &q.path).await?
        && bucket.storage.is_plain_http()
    {
        return bucket.download().await;
    }
    let fields = [("place", q.place), ("path", q.path)];
    let input = api::Input::new(
        fields
            .map(|(name, v)| (name.into(), v.into()))
            .into_iter()
            .collect(),
    );
    let found = link(&app, &actor, &input).await?;
    Ok(Redirect::to(found["url"].as_str().unwrap_or("/")).into_response())
}

pub async fn job(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    admin_only(actor)?;
    let job = jobs::load(app, actor, &i.text("jobId")).await?;
    let last = job.output.trim_end().lines().last().unwrap_or("");
    Ok(json!({"status": job.status, "title": job.title, "last": last}))
}

#[derive(Deserialize)]
pub struct UploadTo {
    place: String,
    path: String,
    name: String,
    #[serde(default)]
    replace: String,
}

/// The body is the file itself. The name may hold folders, for the upload of a whole folder.
pub async fn receive_file(
    State(app): State<App>,
    actor: Actor,
    Query(to): Query<UploadTo>,
    body: Body,
) -> Response {
    let result = async {
        let (folders, name) = to.name.rsplit_once('/').unwrap_or(("", &to.name));
        let folder = normal(&format!("{}/{folders}", to.path))?;
        let root = Root::open(&app, &actor, &to.place, &folder).await?;
        if let (Root::Server(place), false) = (&root, folders.is_empty()) {
            let top = quote(&normal(&to.path)?);
            let script = format!(
                "p={0}; [ -d \"$p\" ] || {{ mkdir -p \"$p\" && chown \"$(stat -c %u:%g {top})\" \"$p\"; }}",
                quote(&folder)
            );
            place.run(&script, Input::None).await?;
        }
        let pieces = body
            .into_data_stream()
            .map_err(|_| AppError::BadRequest("The upload was interrupted.".into()));
        save(root, name, to.replace == "yes", pieces).await
    }
    .await;
    match result {
        Ok(()) => Json(json!({"success": true})).into_response(),
        Err(e) => api::refusal(e),
    }
}

/// The folders that are backed up on a timetable, for the scheduler.
pub const PLANS: &str = "
    select 'folder', id, cron, 'UTC', organization_id, '' from opendeploy.folder_backup where enabled";

pub async fn backups(app: &App, actor: &Actor) -> AppResult<Value> {
    admin_only(actor)?;
    let rows: Vec<Value> = sqlx::query_scalar(
        r#"select to_jsonb(b) || jsonb_build_object('server', coalesce(s.name, 'This server'), 'bucket', d.name,
             'last', (select jsonb_build_object('status', j.status, 'at', j.created_at, 'jobId', j.id) from opendeploy.job j
                      where j.id = b.last_job))
           from opendeploy.folder_backup b join destination d on d."destinationId" = b.destination_id
           left join server s on s."serverId" = b.server_id
           where b.organization_id = $1 order by b.created_at desc"#,
    )
    .bind(&actor.org_id)
    .fetch_all(&app.pool)
    .await?;
    Ok(rows.into())
}

pub async fn save_backup(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    let root = Root::open(app, actor, &i.text("place"), &i.text("path")).await?;
    let place = server_only(root)?;
    if place.path == "/" {
        return bad("Choose a folder, not the whole server.");
    }
    let destination = i.text("destinationId");
    storage::load(app, actor, &destination).await?;
    let cron = i.text("cron");
    runs::check_cron(&cron, "UTC")?;
    let keep = i.number("keep", 7)?;
    if !(1..=1000).contains(&keep) {
        return bad("Keep from 1 to 1000 backups.");
    }
    let id = match i.text("id") {
        id if id.is_empty() => random(21),
        id => id,
    };
    let saved = sqlx::query(
        "insert into opendeploy.folder_backup (id, organization_id, server_id, path, destination_id, cron, keep, enabled, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (id) do update set server_id = $3, path = $4, destination_id = $5, cron = $6, keep = $7, enabled = $8
           where folder_backup.organization_id = $2",
    )
    .bind(&id)
    .bind(&actor.org_id)
    .bind(&place.view.id)
    .bind(&place.path)
    .bind(&destination)
    .bind(cron.trim())
    .bind(keep as i32)
    .bind(!i.has("enabled") || i.flag("enabled"))
    .bind(now_iso())
    .execute(&app.pool)
    .await?;
    if saved.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(json!({"id": id}))
}

pub async fn remove_backup(app: &App, actor: &Actor, i: &api::Input) -> AppResult<Value> {
    admin_only(actor)?;
    let done =
        sqlx::query("delete from opendeploy.folder_backup where id = $1 and organization_id = $2")
            .bind(i.text("id"))
            .bind(&actor.org_id)
            .execute(&app.pool)
            .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(json!({"success": true}))
}

pub async fn run_backup(app: &App, actor: &Actor, id: &str) -> AppResult<String> {
    let row: Value = sqlx::query_scalar(
        "select to_jsonb(b) from opendeploy.folder_backup b where id = $1 and organization_id = $2",
    )
    .bind(id)
    .bind(&actor.org_id)
    .fetch_one(&app.pool)
    .await?;
    let text = |key: &str| row[key].as_str().unwrap_or("").to_string();
    let (server, path) = (text("server_id"), text("path"));
    let storage = storage::load(app, actor, &text("destination_id")).await?;
    let (_, target) = servers::reach(app, actor, &server).await?;
    // Two folders of the same name must not remove each other's backups.
    let folder = format!("folders/{server}{path}/");
    let name = base_name(&path).to_string();
    let file = format!(
        "{name}-{}.tar.gz",
        chrono::Utc::now().format("%Y-%m-%dT%H-%M-%SZ")
    );
    let to = quote(&storage.new_file(&format!("{folder}{file}")));
    let script = format!(
        "set -e
{}work=$(mktemp -d /var/tmp/opendeploy-backup-XXXXXX); trap 'rm -rf \"$work\"' EXIT
[ -e {p} ] || {{ echo 'The folder does not exist any more.' >&2; exit 1; }}
echo 'Saving the folder.'
{{ tar -C {} -czf - -- {}; code=$?; [ $code -le 1 ] || touch \"$work/failed\"; }} | rclone rcat {to} || touch \"$work/failed\"
if [ -e \"$work/failed\" ]; then
  rclone deletefile {to} >/dev/null 2>&1 </dev/null || true
  echo 'The backup failed, so the incomplete file was removed.' >&2
  exit 1
fi
echo {}
{}",
        storage.script()?,
        quote(parent(&path)),
        quote(&format!("./{name}")),
        quote(&format!("Saved as {folder}{file}.")),
        storage::retention(
            &storage,
            &folder,
            "*.tar.gz",
            row["keep"].as_i64()
        ),
        p = quote(&path),
    );
    let title = format!("Back up the folder {path}");
    let url = jobs::spawn(app, actor, title, move |job| async move {
        target.root_secret_job(&script, &job).await
    })
    .await?;
    sqlx::query("update opendeploy.folder_backup set last_job = $1 where id = $2")
        .bind(url.trim_start_matches("/jobs/"))
        .bind(id)
        .execute(&app.pool)
        .await?;
    Ok(url)
}

pub async fn reads(app: &App, actor: &Actor, action: &str, i: &api::Input) -> AppResult<Value> {
    match action {
        "places" => places(app, actor).await,
        "list" => list(app, actor, i).await,
        "read" => read(app, actor, i).await,
        "measure" => measure(app, actor, i).await,
        "link" => link(app, actor, i).await,
        "job" => job(app, actor, i).await,
        "backups" => backups(app, actor).await,
        _ => Err(AppError::NotFound),
    }
}

pub async fn writes(app: &App, actor: &Actor, action: &str, i: &api::Input) -> AppResult<Value> {
    match action {
        "write" => write(app, actor, i).await,
        "create" => create(app, actor, i).await,
        "rename" => rename(app, actor, i).await,
        "remove" => remove(app, actor, i).await,
        "transfer" => transfer(app, actor, i).await,
        "compress" => compress(app, actor, i).await,
        "extract" => extract(app, actor, i).await,
        "rights" => rights(app, actor, i).await,
        "saveBackup" => save_backup(app, actor, i).await,
        "removeBackup" => remove_backup(app, actor, i).await,
        "runBackup" => {
            admin_only(actor)?;
            Ok(started(&run_backup(app, actor, &i.text("id")).await?))
        }
        _ => Err(AppError::NotFound),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_get_a_readable_name() {
        assert_eq!(copy_name("notes.txt", 1), "notes copy.txt");
        assert_eq!(copy_name("notes.txt", 2), "notes copy 2.txt");
        assert_eq!(copy_name(".env", 1), ".env copy");
        assert_eq!(copy_name("folder", 3), "folder copy 3");
    }

    #[test]
    fn archives_are_known_by_their_name() {
        assert_eq!(unpack("a.b.tar.gz"), Some(("a.b", "tar")));
        assert_eq!(unpack("A.ZIP"), Some(("A", "zip")));
        assert_eq!(unpack("dump.sql.gz"), Some(("dump.sql", "gz")));
        assert_eq!(unpack(".zip"), None);
        assert_eq!(unpack("..zip"), None);
        assert_eq!(unpack("...tar.gz"), None);
        assert_eq!(unpack("a.txt"), None);
    }

    #[test]
    fn zip_listings_reject_traversal_and_symlinks() {
        let safe = "app/\napp/index.js\n\x1d\
            drwxr-xr-x  3.0 unx        0 bx stor 26-Jan-01 12:00 app/\n\
            -rw-r--r--  3.0 unx       12 tx defN 26-Jan-01 12:00 app/index.js\n";
        assert!(check_zip_listing(safe).is_ok());

        let dos = "dir/\ndir/readme.txt\n\x1d\
            drwx---     2.0 fat        0 b- stor 26-Jan-01 12:00 dir/\n\
            -rw-a--     2.0 fat       10 t- defN 26-Jan-01 12:00 dir/readme.txt\n";
        assert!(check_zip_listing(dos).is_ok());

        let untyped = "a/it s.txt\nb.txt\n\x1d\
            Archive:  ./py.zip\n\
            Zip file size: 208 bytes, number of entries: 2\n\
            ?rw-------  2.0 unx        2 b- stor 27-Jan-01 08:32 a/it s.txt\n\
            ?rw-------  2.0 unx        2 b- stor 27-Jan-01 08:32 b.txt\n\
            2 files, 4 bytes uncompressed, 4 bytes compressed:  0.0%\n";
        assert!(check_zip_listing(untyped).is_ok());

        let fifo = "p\n\x1dprw-r--r--  2.0 unx        0 b- stor 80-Jan-01 00:00 p\n";
        assert!(check_zip_listing(fifo).is_err());

        let abs = "/etc/passwd\n\x1d-rw-r--r--  3.0 unx 10 tx stor 26-Jan-01 12:00 /etc/passwd\n";
        assert!(check_zip_listing(abs).is_err());

        let parent = "a/../../etc/cron.d/x\n\x1d-rw-r--r--  3.0 unx 10 tx stor 26-Jan-01 12:00 a/../../etc/cron.d/x\n";
        assert!(check_zip_listing(parent).is_err());

        let win =
            "a\\..\\..\\evil\n\x1d-rw-a--     2.0 fat 10 b- stor 26-Jan-01 12:00 a\\..\\..\\evil\n";
        assert!(check_zip_listing(win).is_err());

        let link = "app/link\n\x1dlrwxrwxrwx  3.0 unx 11 tx stor 26-Jan-01 12:00 app/link\n";
        assert!(check_zip_listing(link).is_err());

        let mismatch = "a.txt\n\x1d";
        assert!(check_zip_listing(mismatch).is_err());
    }

    #[test]
    fn tar_listings_reject_traversal_and_unsafe_links() {
        let safe = "\
            drwxr-xr-x root/root         0 2026-01-01 12:00 ./\n\
            drwxr-xr-x root/root         0 2026-01-01 12:00 ./app/\n\
            -rw-r--r-- root/root        12 2026-01-01 12:00 ./app/main.txt\n\
            -rw-r--r-- root/root        12 2026-01-01 12:00 \\303\\274ber.txt\n\
            lrwxrwxrwx root/root         0 2026-01-01 12:00 app/sub/cur -> ../main.txt\n\
            hrw-r--r-- root/root         0 2026-01-01 12:00 app/copy link to app/main.txt\n";
        assert!(check_tar_listing(safe).is_ok());

        let busybox_hard = "\
            -rw-r--r-- 0/0        12 2026-01-01 12:00:00 app/main.txt\n\
            hrw-r--r-- 0/0         0 2026-01-01 12:00:00 app/copy -> app/main.txt\n";
        assert!(check_tar_listing(busybox_hard).is_ok());

        for bad_listing in [
            "-rw-r--r-- root/root 1 2026-01-01 12:00 /etc/passwd\n",
            "-rw-r--r-- root/root 1 2026-01-01 12:00 a/../../etc/passwd\n",
            "lrwxrwxrwx root/root 0 2026-01-01 12:00 link -> /etc/passwd\n",
            "lrwxrwxrwx root/root 0 2026-01-01 12:00 a/link -> ../../etc/passwd\n",
            "lrwxrwxrwx root/root 0 2026-01-01 12:00 a/link -> sub/../../etc\n",
            "hrw-r--r-- root/root 0 2026-01-01 12:00 hard link to /etc/passwd\n",
            "hrw-r--r-- root/root 0 2026-01-01 12:00 hard link to ../secret\n",
            "crw-rw-rw- root/root 1, 3 2026-01-01 12:00 dev/null\n",
            "lrwxrwxrwx root/root 0 2026-01-01 12:00 a/dir -> ..\n-rw-r--r-- root/root 1 2026-01-01 12:00 a/dir/pwn\n",
            "garbage line\n",
        ] {
            assert!(check_tar_listing(bad_listing).is_err(), "{bad_listing}");
        }
    }

    #[test]
    fn only_existing_items_are_named() {
        let paths = ["/a".to_string(), "/b".to_string()];
        assert_eq!(numbered("1\n7\nx\n", &paths), ["/b"]);
    }
}
