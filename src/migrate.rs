use anyhow::{Context, Result};
use include_dir::{Dir, include_dir};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, PgPool};

static DRIZZLE: Dir = include_dir!("$CARGO_MANIFEST_DIR/migrations");

#[derive(Deserialize)]
struct Journal {
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    when: i64,
    tag: String,
}

/// Applies the same migration files as the TypeScript build and records them the way
/// drizzle does, so either build can be started against one database.
pub async fn run(pool: &PgPool) -> Result<()> {
    let journal: Journal = serde_json::from_slice(
        DRIZZLE
            .get_file("meta/_journal.json")
            .context("migration journal missing")?
            .contents(),
    )?;

    let mut tx = pool.begin().await?;
    sqlx::query("select pg_advisory_xact_lock(724001)")
        .execute(&mut *tx)
        .await?;
    // Postgres looks in a schema named like the database user first, and that user is often called
    // "opendeploy" too. The tables of drizzle would then end up there.
    sqlx::query("set local search_path to public")
        .execute(&mut *tx)
        .await?;
    // OpenDeploy's own tables stay out of "public" so drizzle never sees tables it does not know
    // about. The schema comes first because migrations of ours use it too.
    sqlx::raw_sql(
        r#"create schema if not exists drizzle;
           create table if not exists drizzle.__drizzle_migrations
             (id serial primary key, hash text not null, created_at bigint);
           do $$ begin
             if to_regnamespace('dokploy_rs') is not null and to_regnamespace('opendeploy') is null then
               alter schema dokploy_rs rename to opendeploy;
             end if;
           end $$;
           create schema if not exists opendeploy;"#,
    )
    .execute(&mut *tx)
    .await?;
    let last: Option<i64> =
        sqlx::query_scalar("select max(created_at) from drizzle.__drizzle_migrations")
            .fetch_one(&mut *tx)
            .await?;

    for entry in journal
        .entries
        .iter()
        .filter(|e| last.is_none_or(|l| e.when > l))
    {
        let file = DRIZZLE
            .get_file(format!("{}.sql", entry.tag))
            .with_context(|| format!("migration {} missing", entry.tag))?;
        let sql = file.contents_utf8().context("migration is not UTF-8")?;
        for statement in sql.split("--> statement-breakpoint") {
            if statement.trim().is_empty() {
                continue;
            }
            sqlx::raw_sql(AssertSqlSafe(statement.to_string()))
                .execute(&mut *tx)
                .await
                .with_context(|| format!("migration {} failed", entry.tag))?;
        }
        sqlx::query("insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)")
            .bind(hex::encode(Sha256::digest(file.contents())))
            .bind(entry.when)
            .execute(&mut *tx)
            .await?;
    }

    sqlx::raw_sql(
        r#"create table if not exists opendeploy.host_key (
             server_id text primary key references public.server("serverId") on delete cascade,
             fingerprint text not null
           );
           create table if not exists opendeploy.managed_access (
             server_id text primary key references public.server("serverId") on delete cascade,
             key_id text unique not null references public."ssh-key"("sshKeyId") on delete restrict,
             mode text not null
           );
           alter table opendeploy.managed_access add column if not exists retired text;
           alter table opendeploy.managed_access drop constraint if exists managed_access_mode_check;
           create or replace view opendeploy.shared_ssh_keys as
             select k.* from public."ssh-key" k where not exists (
               select 1 from opendeploy.managed_access a where a.key_id = k."sshKeyId"
             );
           create table if not exists opendeploy.job (
             id text primary key,
             organization_id text not null references public.organization(id) on delete cascade,
             user_email text not null,
             title text not null,
             status text not null,
             output text not null default '',
             created_at timestamptz not null default now(),
             finished_at timestamptz
           );
           create index if not exists job_org_idx on opendeploy.job (organization_id, created_at desc);
           create table if not exists opendeploy.suggestion (
             id text primary key,
             organization_id text not null references public.organization(id) on delete cascade,
             environment_id text not null,
             server_id text not null,
             request text not null,
             job_id text,
             result jsonb,
             created_at timestamptz not null default now()
           );
           create table if not exists opendeploy.monitor (
             server_id text primary key,
             cpu smallint not null,
             memory smallint not null,
             disk smallint not null
           );
           create table if not exists opendeploy.load (
             server_id text not null,
             at timestamptz not null default now(),
             cpu real not null,
             memory real not null,
             disk real not null,
             received real,
             sent real
           );
           create index if not exists load_idx on opendeploy.load (server_id, at);
           create table if not exists opendeploy.service_load (
             server_id text not null,
             name text not null,
             at timestamptz not null default now(),
             cpu real not null,
             memory real not null
           );
           create index if not exists service_load_idx on opendeploy.service_load (server_id, name, at);
           create index if not exists service_load_at_idx on opendeploy.service_load (server_id, at);
           create table if not exists opendeploy.automatic (
             application_id text primary key references public.application("applicationId") on delete cascade,
             name text not null default '',
             port integer not null default 3000,
             services boolean not null default true
           );
           create table if not exists opendeploy.public_link (
             application_id text primary key references public.application("applicationId") on delete cascade
           );
           create table if not exists opendeploy.folder_backup (
             id text primary key,
             organization_id text not null references public.organization(id) on delete cascade,
             server_id text not null,
             path text not null,
             destination_id text not null references public.destination("destinationId") on delete cascade,
             cron text not null,
             keep integer not null,
             enabled boolean not null,
             last_job text,
             created_at text not null
           );
           create table if not exists opendeploy.moved_organization (
             theirs text primary key,
             ours text not null references public.organization(id) on delete cascade
           );
           create table if not exists opendeploy.template_source (
             id text primary key,
             organization_id text not null references public.organization(id) on delete cascade,
             name text not null,
             url text not null,
             kind text not null,
             branch text not null,
             folder text not null,
             ssh_key_id text,
             read_at timestamptz,
             created_at timestamptz not null default now()
           );
           create table if not exists opendeploy.template (
             id text primary key,
             source_id text not null references opendeploy.template_source(id) on delete cascade,
             entry jsonb not null,
             file text not null,
             path text not null,
             config text,
             env text not null,
             logo text,
             repository boolean not null,
             changed boolean not null
           );
           create index if not exists template_source_idx on opendeploy.template (source_id);
           create table if not exists opendeploy.server_connect (
             id text primary key,
             secret_hash bytea not null,
             ssh_key_id text not null references public."ssh-key"("sshKeyId") on delete cascade,
             organization_id text not null references public.organization(id) on delete cascade,
             user_id text not null references public."user"(id) on delete cascade,
             server_type text not null,
             cleanup boolean not null,
             expires_at timestamptz not null,
             used_at timestamptz
           );
           create table if not exists opendeploy.made_for (
             database_id text primary key,
             kind text not null,
             origin text not null
           );
           create table if not exists opendeploy.local_model (
             compose_id text primary key references public.compose("composeId") on delete cascade,
             model text not null,
             bytes bigint not null,
             voice boolean not null
           );
           alter table opendeploy.local_model add column if not exists language text not null default 'bn';
           create table if not exists opendeploy.agent (
             id text primary key,
             organization_id text not null references public.organization(id) on delete cascade,
             compose_id text references opendeploy.local_model(compose_id) on delete set null,
             name text not null,
             instructions text not null,
             greeting text not null,
             color text not null,
             sites text[] not null,
             speech boolean not null,
             enabled boolean not null,
             created_at timestamptz not null default now()
           );
           create table if not exists opendeploy.license (
             single boolean primary key default true check (single),
             key text not null,
             added_at timestamptz not null default now()
           );
           alter type public."buildType" add value if not exists 'auto';"#,
    )
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "needs an empty PostgreSQL database of the user opendeploy in MIGRATE_TEST_DB"]
    async fn fills_an_empty_database_of_the_user_opendeploy() -> Result<()> {
        let pool = PgPool::connect(&std::env::var("MIGRATE_TEST_DB")?).await?;
        run(&pool).await?;
        run(&pool).await?;
        let (user, misplaced): (String, bool) = sqlx::query_as(
            "select current_user::text, to_regclass('opendeploy.registry') is not null
               or to_regclass('public.registry') is null",
        )
        .fetch_one(&pool)
        .await?;
        assert_eq!(user, "opendeploy");
        assert!(!misplaced);
        Ok(())
    }
}
