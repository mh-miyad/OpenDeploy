//! Dokploy on the same machine: running next to it, and taking over everything it manages.
//!
//! Both programs name services, networks and files the same way, so only the database has to move.
//! Running applications are not touched.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use chrono::NaiveDateTime;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgPoolOptions;
use sqlx::{AssertSqlSafe, PgConnection, PgPool};

use crate::access::Actor;
use crate::crypto::Foreign;
use crate::error::{AppResult, bad};
use crate::exec::Target;
use crate::jobs::{self, Job};
use crate::self_backup::{self, Database, execute, identifier};
use crate::util::{quote, random};
use crate::{App, keys, migrate, servers, swarm, traefik};

const FOLDER: &str = "/var/lib/opendeploy/from-dokploy";
const LOCK: &str = "move:dokploy";
const ROWS_AT_ONCE: usize = 500;

/// Sign-ins and tokens end with the secret of Dokploy. The settings belong to the machine and are
/// taken over one by one.
const LEFT_BEHIND: [&str; 5] = [
    "session",
    "verification",
    "webServerSettings",
    "agent_metric",
    "jwks",
];

/// What belongs to a person who has an account here already.
const OF_ACCOUNT: [&str; 4] = ["user", "account", "two_factor", "passkey"];

const LOOK: &str = r#"
docker service inspect dokploy >/dev/null 2>&1 || exit 0
echo "image=$(docker service inspect dokploy --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')"
echo "replicas=$(docker service inspect dokploy --format '{{if .Spec.Mode.Replicated}}{{.Spec.Mode.Replicated.Replicas}}{{end}}')"
echo "panel=$(docker ps -q -f label=com.docker.swarm.service.name=dokploy | head -n1)"
database=$(docker ps -q -f label=com.docker.swarm.service.name=dokploy-postgres | head -n1)
echo "database=$database"
[ -n "$database" ] || exit 0
ask() { docker exec "$database" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -AtF " " -c "$1"' sh "$1" 2>/dev/null; }
libsql=0
if [ "$(ask "select to_regclass('public.libsql') is not null")" = t ]; then
  libsql=$(ask 'select count(*) from libsql')
  case "$libsql" in ''|*[!0-9]*) libsql=0;; esac
fi
echo "counts=$(ask "select (select count(*) from project), (select count(*) from application), (select count(*) from compose),
  (select count(*) from postgres) + (select count(*) from mysql) + (select count(*) from mariadb) + (select count(*) from mongo) + (select count(*) from redis) + $libsql,
  (select count(*) from \"user\")")"
echo "busy=$(ask "select count(*) from deployment where status = 'running' and \"startedAt\"::timestamptz > now() - interval '1 hour'")"
echo "organization=$(ask 'select id from organization order by created_at, id limit 1')"
"#;

#[derive(Default)]
struct Found(HashMap<String, String>);

impl Found {
    async fn read(target: &Target) -> AppResult<Self> {
        Ok(Self::parse(&target.root(LOOK).await?.ok()?))
    }

    fn parse(text: &str) -> Self {
        let lines = text.lines().filter_map(|l| l.split_once('='));
        Self(lines.map(|(k, v)| (k.into(), v.trim().into())).collect())
    }

    fn get(&self, key: &str) -> &str {
        self.0.get(key).map_or("", String::as_str)
    }

    fn exists(&self) -> bool {
        !self.get("image").is_empty()
    }

    fn is_on(&self) -> bool {
        self.exists() && self.get("replicas") != "0"
    }

    fn version(&self) -> &str {
        let image = self.get("image").split('@').next().unwrap_or("");
        image.rsplit_once(':').map_or("", |(_, tag)| tag)
    }
}

/// Whether Dokploy manages this machine right now.
pub async fn is_on(target: &Target) -> AppResult<bool> {
    Ok(Found::read(target).await?.is_on())
}

pub async fn status(app: &App, actor: &Actor) -> AppResult<Value> {
    if self_backup::owner_only(actor).is_err() {
        return Ok(json!({"found": false}));
    }
    let (_, target) = servers::reach(app, actor, "local").await?;
    let found = Found::read(&target).await?;
    let mut counts = found
        .get("counts")
        .split(' ')
        .map(|n| n.parse().unwrap_or(0));
    let mut count = || counts.next().unwrap_or(0_i64);
    let moved: Option<(String, String)> =
        sqlx::query_as(
            "select id, name from organization
             where id = coalesce((select ours from opendeploy.moved_organization where theirs = $1), $1)",
        )
        .bind(found.get("organization"))
        .fetch_optional(&app.pool)
        .await?;
    Ok(json!({
        "found": found.exists(), "running": found.is_on(), "version": found.version(),
        "projects": count(), "applications": count(), "compose": count(), "databases": count(), "users": count(),
        "organization": moved.map(|(id, name)| json!({"id": id, "name": name})),
    }))
}

/// Turns Dokploy on again after everything was moved.
pub async fn start(app: &App, actor: &Actor) -> AppResult<Value> {
    self_backup::owner_only(actor)?;
    let _lock = swarm::lock(app, LOCK)?;
    let (_, target) = servers::open(app, actor, "local").await?;
    traefik::give_panel_file_back(&target).await?;
    let script = "docker service scale -d dokploy=1 >/dev/null";
    target.root(script).await?.ok()?;
    Ok(json!({"success": true}))
}

/// Removes the containers of Dokploy itself. Its database stays in the volume `dokploy-postgres`.
pub async fn remove(app: &App, actor: &Actor) -> AppResult<Value> {
    self_backup::owner_only(actor)?;
    let _lock = swarm::lock(app, LOCK)?;
    let (_, target) = servers::open(app, actor, "local").await?;
    if is_on(&target).await? {
        return bad("Dokploy still runs. Move everything first.");
    }
    let script = "for name in dokploy dokploy-agent dokploy-redis dokploy-postgres; do
  ! docker service inspect $name >/dev/null 2>&1 || docker service rm $name >/dev/null || exit 1
done";
    target.root(script).await?.ok()?;
    Ok(json!({"success": true}))
}

pub async fn take_over(app: &App, actor: &Actor) -> AppResult<Value> {
    self_backup::owner_only(actor)?;
    let (_, target) = servers::open(app, actor, "local").await?;
    let found = Found::read(&target).await?;
    if !found.exists() {
        return bad("Dokploy was not found on this machine.");
    }
    if found.get("panel").is_empty() || found.get("database").is_empty() {
        return bad(
            "Dokploy must be running, because only then its database and its key can be read. Start it with: docker service scale dokploy-postgres=1 dokploy=1",
        );
    }
    if !matches!(found.get("busy"), "" | "0") {
        return bad("Dokploy is deploying something right now. Try again when it has finished.");
    }
    let lock = swarm::lock(app, LOCK)?;
    let db = Database::new(app).await?;
    let (inner, mover) = (app.clone(), actor.clone());
    let url = jobs::spawn(
        app,
        actor,
        "Move everything from Dokploy".into(),
        move |job| async move {
            let _lock = lock;
            let result = carry(&inner, &mover, &target, &found, &db, &job).await;
            let scratch = scratch(&db);
            if let Ok(mut admin) = db.connect("postgres").await {
                let drop = format!(
                    "drop database if exists {} with (force)",
                    identifier(&scratch)
                );
                let _ = execute(&mut admin, drop).await;
            }
            if result.is_err() {
                job.line("\nNothing was moved. Dokploy starts again as it was.");
                let _ = target
                    .root("docker service scale -d dokploy=1 >/dev/null")
                    .await;
            }
            result
        },
    )
    .await?;
    Ok(json!({"success": true, "jobId": url.strip_prefix("/jobs/")}))
}

fn scratch(db: &Database) -> String {
    format!("{}_from_dokploy", db.name)
}

async fn carry(
    app: &App,
    actor: &Actor,
    target: &Target,
    found: &Found,
    db: &Database,
    job: &Arc<Job>,
) -> AppResult<()> {
    let secrets = target
        .root(&format!(
            r#"docker exec {} sh -c 'for name in BETTER_AUTH_SECRET ENCRYPTION_KEY; do
  eval "value=\${{$name:-}} file=\${{${{name}}_FILE:-}}"
  [ -n "$value" ] || [ -z "$file" ] || value=$(cat "$file")
  printf "%s\n" "$value"
done'"#,
            quote(found.get("panel"))
        ))
        .await?
        .ok()?;
    let mut secrets = secrets.lines().map(str::trim);
    let foreign = Foreign::new(secrets.next().unwrap_or(""), secrets.next().unwrap_or(""));

    job.line("Pausing Dokploy, so that nothing changes meanwhile. Your applications keep running.");
    let scratch = scratch(db);
    let file = format!("{FOLDER}/database.dump");
    target
        .root_job(
            &format!(
                "set -e
docker service scale -d dokploy=0 >/dev/null
for _ in $(seq 60); do [ -n \"$(docker ps -q -f label=com.docker.swarm.service.name=dokploy)\" ] || break; sleep 1; done
echo 'Copying its database.'
umask 077; mkdir -p {FOLDER}
docker exec {} sh -c 'pg_dump -Fc -U \"$POSTGRES_USER\" \"$POSTGRES_DB\"' >{file}.part
mv {file}.part {file}",
                quote(found.get("database"))
            ),
            None,
            job,
        )
        .await?;
    let mut admin = db.connect("postgres").await?;
    for sql in [
        "drop database if exists {}",
        "create database {} template template0",
    ] {
        execute(&mut admin, sql.replace("{}", &identifier(&scratch))).await?;
    }
    target
        .root_secret_job(
            &format!(
                "set -e\n{}pg pg_restore --no-password --no-owner --no-acl --exit-on-error -d {} <{file}",
                db.client(),
                quote(&scratch),
            ),
            job,
        )
        .await?;
    let from = PgPoolOptions::new()
        .max_connections(2)
        .connect_with(db.options.clone().database(&scratch))
        .await?;
    if let Err(e) = migrate::run(&from).await {
        tracing::error!("the database of Dokploy: {e:#}");
        return bad("The database of this version of Dokploy could not be read.");
    }
    let (applied, known) = (latest(&from).await?, latest(&app.pool).await?);
    if applied > known {
        job.line(
            "This Dokploy is newer than OpenDeploy. Settings that only it knows are left out.",
        );
    }

    job.line("Moving projects, services, domains, people and settings.");
    let mut tx = app.pool.begin().await?;
    let moved = copy(&mut tx, &from, actor, &foreign).await?;
    tx.commit().await?;
    from.close().await;
    if let Err(e) = keys::protect_existing(&app.pool).await {
        tracing::warn!("The SSH keys from Dokploy stay as they are: {e:#}");
    }
    for (table, count) in &moved.counts {
        job.line(&format!("  {table}: {count}"));
    }
    if moved.unreadable > 0 {
        job.line(&format!(
            "{} saved values could not be read with the key of Dokploy and were moved as they are.",
            moved.unreadable
        ));
    }
    if let Err(e) = traefik::take_panel_over(app, target, moved.host.as_deref(), job).await {
        job.line(&format!(
            "The domain of Dokploy still has to be set in OpenDeploy: {}",
            jobs::describe(e)
        ));
    }
    job.line(&format!(
        "
Everything has moved. It is in the organization \"{}\". Your applications and databases were not restarted.
Dokploy is turned off. Its data is still there, and a copy of its database is in {file}.
To go back, run: docker service scale dokploy=1",
        moved.organization
    ));
    Ok(())
}

async fn latest(pool: &PgPool) -> AppResult<Option<i64>> {
    Ok(
        sqlx::query_scalar("select max(created_at) from drizzle.__drizzle_migrations")
            .fetch_one(pool)
            .await?,
    )
}

#[derive(Default)]
struct Moved {
    counts: BTreeMap<String, u64>,
    unreadable: usize,
    organization: String,
    /// The organization of Dokploy whose content went into the unused one of this account.
    joined: Option<(String, String)>,
    /// The domain at which Dokploy could be opened.
    host: Option<String>,
}

async fn columns(db: impl sqlx::PgExecutor<'_>) -> AppResult<BTreeMap<String, Vec<String>>> {
    let rows: Vec<(String, Vec<String>)> = sqlx::query_as(
        "select c.table_name::text, array_agg(c.column_name::text order by c.ordinal_position)
         from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
         where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.is_generated = 'NEVER' group by 1",
    )
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().collect())
}

/// Changes the texts in a row: ids of what is known here under another id, and saved secrets,
/// which are encrypted with another key here.
fn translate(
    value: &mut Value,
    ids: &HashMap<String, String>,
    foreign: &Foreign,
    unreadable: &mut usize,
) {
    match value {
        Value::String(text) => {
            if let Some(id) = ids.get(text) {
                *text = id.clone();
            } else if let Some(converted) = foreign.convert(text) {
                match converted {
                    Ok(new) => *text = new,
                    Err(_) => *unreadable += 1,
                }
            }
        }
        Value::Array(list) => {
            for item in list {
                translate(item, ids, foreign, unreadable);
            }
        }
        Value::Object(map) => {
            for item in map.values_mut() {
                translate(item, ids, foreign, unreadable);
            }
        }
        _ => {}
    }
}

/// Whether nothing was made in the organization yet. Then the one of Dokploy takes its place,
/// instead of standing next to an empty one, often with the same name.
async fn is_unused(tx: &mut PgConnection, organization: &str) -> AppResult<bool> {
    let queries: Vec<String> = sqlx::query_scalar(
        r#"select format('select exists (select 1 from %s where %I = $1)', c.conrelid::regclass, a.attname)
           from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
           where c.contype = 'f' and c.confrelid = 'organization'::regclass
             and c.conrelid not in ('member'::regclass, 'audit_log'::regclass, 'opendeploy.job'::regclass)"#,
    )
    .fetch_all(&mut *tx)
    .await?;
    let members = "select count(*) > 1 from member where organization_id = $1";
    for query in queries.into_iter().chain([members.to_string()]) {
        let used: bool = sqlx::query_scalar(AssertSqlSafe(query))
            .bind(organization)
            .fetch_one(&mut *tx)
            .await?;
        if used {
            return Ok(false);
        }
    }
    Ok(true)
}

async fn copy(
    tx: &mut PgConnection,
    from: &PgPool,
    actor: &Actor,
    foreign: &Foreign,
) -> AppResult<Moved> {
    let mut moved = Moved::default();
    let people: HashMap<String, String> = {
        let theirs: Vec<(String, String)> =
            sqlx::query_as(r#"select id, lower(email) from "user""#)
                .fetch_all(from)
                .await?;
        let ours: Vec<(String, String)> = sqlx::query_as(r#"select lower(email), id from "user""#)
            .fetch_all(&mut *tx)
            .await?;
        let ours: HashMap<String, String> = ours.into_iter().collect();
        theirs
            .into_iter()
            .filter_map(|(id, email)| Some((id, ours.get(&email)?.clone())))
            .collect()
    };
    let organizations: Vec<(String, Option<String>)> =
        sqlx::query_as("select name, slug from organization")
            .fetch_all(&mut *tx)
            .await?;
    let main: Option<String> =
        sqlx::query_scalar("select id from organization order by created_at, id limit 1")
            .fetch_optional(from)
            .await?;
    let mut ids = people.clone();
    if let Some(main) = main {
        // Someone may go back to Dokploy and move again later.
        let before: Option<String> =
            sqlx::query_scalar("select ours from opendeploy.moved_organization where theirs = $1")
                .bind(&main)
                .fetch_optional(&mut *tx)
                .await?;
        let ours = match before {
            Some(ours) => Some(ours),
            None if main != actor.org_id && is_unused(&mut *tx, &actor.org_id).await? => {
                Some(actor.org_id.clone())
            }
            None => None,
        };
        if let Some(ours) = ours {
            ids.insert(main.clone(), ours.clone());
            moved.joined = Some((main, ours));
        }
    }
    let joined = moved
        .joined
        .as_ref()
        .map_or("", |(_, ours)| ours)
        .to_string();

    // Rows may arrive before those they refer to. `check_references` looks at them afterwards.
    let free = "set local session_replication_role = replica";
    if sqlx::raw_sql(free).execute(&mut *tx).await.is_err() {
        return bad(
            "The database user of OpenDeploy needs to be a superuser to take over the data.",
        );
    }
    let (theirs, ours) = (columns(from).await?, columns(&mut *tx).await?);
    for (table, known) in &ours {
        let Some(names) = theirs.get(table) else {
            continue;
        };
        if LEFT_BEHIND.contains(&table.as_str()) || table.starts_with("oauth") {
            continue;
        }
        let rows: Vec<Value> = sqlx::query_scalar(AssertSqlSafe(format!(
            "select to_jsonb(t) from {} t",
            identifier(table)
        )))
        .fetch_all(from)
        .await?;
        let mut rows: Vec<Value> = rows
            .into_iter()
            .filter(|row| {
                let person = if table == "user" { "id" } else { "user_id" };
                let known = row[person]
                    .as_str()
                    .is_some_and(|id| people.contains_key(id));
                !(known && OF_ACCOUNT.contains(&table.as_str()))
            })
            .collect();
        for row in &mut rows {
            translate(row, &ids, foreign, &mut moved.unreadable);
            match table.as_str() {
                "two_factor" => {
                    for column in ["secret", "backup_codes"] {
                        match foreign.reseal(row[column].as_str().unwrap_or("")) {
                            Ok(text) => row[column] = text.into(),
                            Err(_) => moved.unreadable += 1,
                        }
                    }
                }
                "organization" if row["id"] != joined.as_str() => {
                    if organizations
                        .iter()
                        .any(|(_, slug)| slug.as_deref() == row["slug"].as_str())
                    {
                        row["slug"] = Value::Null;
                    }
                    if organizations
                        .iter()
                        .any(|(name, _)| row["name"] == name.as_str())
                    {
                        row["name"] =
                            format!("{} (Dokploy)", row["name"].as_str().unwrap_or("")).into();
                    }
                }
                // A key keeps its organization in a text of its own.
                "apikey" => {
                    if let (Some((main, ours)), Some(text)) =
                        (&moved.joined, row["metadata"].as_str())
                    {
                        row["metadata"] = text.replace(main.as_str(), ours).into();
                    }
                }
                // Whoever has an account here keeps opening the organization they chose here.
                "member" if people.values().any(|id| row["user_id"] == id.as_str()) => {
                    row["is_default"] = false.into();
                }
                _ => {}
            }
        }
        if table == "member" {
            rows.retain(|row| {
                row["user_id"] != actor.id.as_str() || row["organization_id"] != joined.as_str()
            });
        }
        let list = known
            .iter()
            .filter(|c| names.contains(c))
            .map(|c| identifier(c))
            .collect::<Vec<_>>()
            .join(", ");
        let insert = format!(
            "insert into {0} ({list}) select {list} from jsonb_populate_recordset(null::{0}, $1) on conflict do nothing",
            identifier(table)
        );
        let mut count = 0;
        for rows in rows.chunks(ROWS_AT_ONCE) {
            let done = sqlx::query(AssertSqlSafe(insert.clone()))
                .bind(json!(rows))
                .execute(&mut *tx)
                .await;
            match done {
                Ok(done) => count += done.rows_affected(),
                Err(e) => return bad(format!("The table {table} could not be moved: {e}")),
            }
        }
        if count > 0 {
            moved.counts.insert(table.clone(), count);
        }
    }
    sqlx::raw_sql("set local session_replication_role = origin")
        .execute(&mut *tx)
        .await?;
    check_references(&mut *tx).await?;
    claim(tx, from, actor, &mut moved).await?;
    Ok(moved)
}

/// Fails if a row refers to one that is missing, for example because its place was taken here.
async fn check_references(tx: &mut PgConnection) -> AppResult<()> {
    let queries: Vec<(String, String)> = sqlx::query_as(
        r#"select c.conrelid::regclass::text,
             format('select exists (select 1 from %s a where %s and not exists (select 1 from %s b where %s))',
               c.conrelid::regclass, string_agg(format('a.%I is not null', x.attname), ' and '),
               c.confrelid::regclass, string_agg(format('a.%I = b.%I', x.attname, y.attname), ' and '))
           from pg_constraint c
           cross join lateral unnest(c.conkey, c.confkey) as k(own, other)
           join pg_attribute x on x.attrelid = c.conrelid and x.attnum = k.own
           join pg_attribute y on y.attrelid = c.confrelid and y.attnum = k.other
           where c.contype = 'f' and c.connamespace = 'public'::regnamespace
           group by c.oid, c.conrelid, c.confrelid"#,
    )
    .fetch_all(&mut *tx)
    .await?;
    for (table, query) in queries {
        let broken: bool = sqlx::query_scalar(AssertSqlSafe(query))
            .fetch_one(&mut *tx)
            .await?;
        if broken {
            return bad(format!(
                "Some rows of {table} belong to something that exists here already in another form."
            ));
        }
    }
    Ok(())
}

/// Gives the person who moves everything access to it, and fills in settings of the machine that
/// were not made here yet.
async fn claim(
    tx: &mut PgConnection,
    from: &PgPool,
    actor: &Actor,
    moved: &mut Moved,
) -> AppResult<()> {
    if let Some((main, ours)) = &moved.joined {
        let (name, logo, created): (String, Option<String>, NaiveDateTime) =
            sqlx::query_as("select name, logo, created_at from organization where id = $1")
                .bind(main)
                .fetch_one(from)
                .await?;
        // It must stay the oldest one. See `User::load`.
        sqlx::query(
            "update organization set name = $1, logo = coalesce(logo, $2), created_at = least(created_at, $3) where id = $4",
        )
        .bind(name)
        .bind(logo)
        .bind(created)
        .bind(ours)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "insert into opendeploy.moved_organization (theirs, ours) values ($1, $2) on conflict do nothing",
        )
        .bind(main)
        .bind(ours)
        .execute(&mut *tx)
        .await?;
    }
    let organizations: Vec<String> =
        sqlx::query_scalar("select id from organization order by created_at, id")
            .fetch_all(from)
            .await?;
    for (i, id) in organizations.iter().enumerate() {
        let id = match &moved.joined {
            Some((main, ours)) if main == id => ours,
            _ => id,
        };
        // The first organization is the one whose members may use this machine. See `User::load`.
        let role = if i == 0 { "owner" } else { "admin" };
        if i == 0 {
            moved.organization = sqlx::query_scalar(
                "update organization set owner_id = $1 where id = $2 returning name",
            )
            .bind(&actor.id)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            sqlx::query(
                "update member set role = 'admin' where organization_id = $1 and role = 'owner' and user_id <> $2",
            )
            .bind(id)
            .bind(&actor.id)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "update member set role = 'owner' where organization_id = $1 and user_id = $2",
            )
            .bind(id)
            .bind(&actor.id)
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query(
            "insert into member (id, organization_id, user_id, role, created_at, is_default)
             select $1, $2, $3, $4, now() at time zone 'utc', false
             where not exists (select 1 from member where organization_id = $2 and user_id = $3)",
        )
        .bind(random(21))
        .bind(id)
        .bind(&actor.id)
        .bind(role)
        .execute(&mut *tx)
        .await?;
    }
    let settings: Option<Value> =
        sqlx::query_scalar(r#"select to_jsonb(s) from "webServerSettings" s limit 1"#)
            .fetch_optional(from)
            .await?;
    let settings = settings.unwrap_or(Value::Object(Map::new()));
    let text = |key: &str| settings[key].as_str().filter(|t| !t.is_empty());
    moved.host = text("host").map(str::to_string);
    sqlx::query(
        r#"update "webServerSettings" set "serverIp" = coalesce("serverIp", $1), "letsEncryptEmail" = coalesce("letsEncryptEmail", $2)"#,
    )
    .bind(text("serverIp"))
    .bind(text("letsEncryptEmail"))
    .execute(&mut *tx)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_machine_says() {
        let found = Found::parse(
            "image=dokploy/dokploy:v0.32.1@sha256:ab\nreplicas=1\npanel=abc\ncounts=1 2 3 4 5\n",
        );
        assert!(found.exists() && found.is_on());
        assert_eq!(found.version(), "v0.32.1");
        assert!(!Found::parse("").exists());
        assert!(!Found::parse("image=dokploy/dokploy:latest\nreplicas=0").is_on());
    }

    #[test]
    fn people_and_secrets_are_translated_everywhere() {
        let foreign = Foreign::new("their secret", "");
        let people = HashMap::from([("old".to_string(), "new".to_string())]);
        let mut row = json!({"userId": "old", "list": ["old", "other"], "env": foreign.example("A=1"), "bad": "enc:v1:AAAA"});
        let mut unreadable = 0;
        translate(&mut row, &people, &foreign, &mut unreadable);
        assert_eq!(row["userId"], "new");
        assert_eq!(row["list"], json!(["new", "other"]));
        assert_eq!(
            crate::crypto::decrypt(row["env"].as_str().unwrap()).unwrap(),
            "A=1"
        );
        assert_eq!((row["bad"].as_str(), unreadable), (Some("enc:v1:AAAA"), 1));
    }

    #[test]
    fn the_script_is_valid_shell() {
        let out = std::process::Command::new("sh")
            .args(["-n", "-c", LOOK])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
}
