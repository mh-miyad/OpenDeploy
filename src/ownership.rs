//! Handing the instance to another member. Whoever owns the oldest organization owns the instance.

use serde_json::{Value, json};
use sqlx::{PgConnection, Row};

use crate::access::Actor;
use crate::error::{AppError, AppResult, bad};
use crate::util::random;
use crate::{App, auth};

const OWNER: &str = "select owner_id from organization order by created_at, id limit 1";

const PERSON: &str = r#"select jsonb_build_object('id', id, 'email', email,
    'firstName', coalesce("firstName", ''), 'lastName', coalesce("lastName", '')) from "user" where id = $1"#;

const ORGANIZATIONS: &str = "select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by created_at, id), '[]')
    from organization where owner_id = $1";

struct Pending {
    to: String,
    expires: String,
    expired: bool,
}

async fn owner(app: &App) -> AppResult<String> {
    Ok(sqlx::query_scalar(OWNER).fetch_one(&app.pool).await?)
}

async fn require_owner(app: &App, actor: &Actor) -> AppResult<()> {
    if owner(app).await? != actor.id || !actor.is_admin() {
        return Err(AppError::Forbidden("Only the instance owner can do this."));
    }
    Ok(())
}

async fn pending(db: &mut PgConnection, lock: bool) -> AppResult<Option<Pending>> {
    let sql = format!(
        r#"select "pendingOwnerId",
             to_char("pendingOwnerExpiresAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             coalesce("pendingOwnerExpiresAt" <= now() at time zone 'utc', true)
           from "webServerSettings" limit 1{}"#,
        if lock { " for update" } else { "" }
    );
    let row = sqlx::query(sqlx::AssertSqlSafe(sql))
        .fetch_optional(db)
        .await?;
    Ok(row.and_then(|r| {
        Some(Pending {
            to: r.get::<Option<String>, _>(0)?,
            expires: r.get::<Option<String>, _>(1).unwrap_or_default(),
            expired: r.get(2),
        })
    }))
}

async fn live(app: &App) -> AppResult<Option<Pending>> {
    let mut db = app.pool.acquire().await?;
    Ok(pending(&mut db, false).await?.filter(|p| !p.expired))
}

async fn person(app: &App, id: &str) -> AppResult<Option<Value>> {
    Ok(sqlx::query_scalar(PERSON)
        .bind(id)
        .fetch_optional(&app.pool)
        .await?)
}

async fn organizations(app: &App, user: &str) -> AppResult<Value> {
    Ok(sqlx::query_scalar(ORGANIZATIONS)
        .bind(user)
        .fetch_one(&app.pool)
        .await?)
}

pub async fn status(app: &App, actor: &Actor) -> AppResult<Value> {
    if require_owner(app, actor).await.is_err() {
        return Ok(json!({"isInstanceOwner": false, "ownedOrganizations": [], "pending": null}));
    }
    let waiting = match live(app).await? {
        Some(p) => person(app, &p.to)
            .await?
            .map(|to| json!({"toUser": to, "expiresAt": p.expires})),
        None => None,
    };
    Ok(json!({
        "isInstanceOwner": true,
        "ownedOrganizations": organizations(app, &actor.id).await?,
        "pending": waiting,
    }))
}

pub async fn recipients(app: &App, actor: &Actor) -> AppResult<Value> {
    require_owner(app, actor).await?;
    Ok(sqlx::query_scalar(
        r#"select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email,
             'firstName', coalesce(u."firstName", ''), 'lastName', coalesce(u."lastName", '')) order by u.email), '[]')
           from "user" u where u.id <> $1 and not coalesce(u.banned, false) and exists (
             select 1 from member m join organization o on o.id = m.organization_id
             where m.user_id = u.id and o.owner_id = $1)"#,
    )
    .bind(&actor.id)
    .fetch_one(&app.pool)
    .await?)
}

pub async fn incoming(app: &App, actor: &Actor) -> AppResult<Value> {
    let Some(p) = live(app).await?.filter(|p| p.to == actor.id) else {
        return Ok(Value::Null);
    };
    let from = owner(app).await?;
    Ok(json!({
        "fromUser": person(app, &from).await?,
        "expiresAt": p.expires,
        "organizations": organizations(app, &from).await?,
    }))
}

pub async fn create(app: &App, actor: &Actor, email: &str, password: String) -> AppResult<Value> {
    require_owner(app, actor).await?;
    auth::confirm_password(app, actor, password).await?;
    let row = sqlx::query(
        r#"select u.id, coalesce(u.banned, false), exists (
             select 1 from member m join organization o on o.id = m.organization_id
             where m.user_id = u.id and o.owner_id = $2)
           from "user" u where lower(u.email) = $1"#,
    )
    .bind(email.trim().to_lowercase())
    .bind(&actor.id)
    .fetch_optional(&app.pool)
    .await?;
    let Some(row) = row else {
        return bad("No user found with that email. Invite them to an organization first.");
    };
    let id: String = row.get(0);
    if id == actor.id {
        return bad("You already own this instance");
    }
    if row.get(1) {
        return bad("This user is deactivated");
    }
    if !row.get::<bool, _>(2) {
        return bad("This user isn't a member of any organization you own.");
    }
    sqlx::query(
        r#"insert into "webServerSettings" (id) select $1 where not exists (select 1 from "webServerSettings")"#,
    )
    .bind(random(21))
    .execute(&app.pool)
    .await?;
    sqlx::query(
        r#"update "webServerSettings" set "pendingOwnerId" = $1,
             "pendingOwnerExpiresAt" = now() at time zone 'utc' + interval '48 hours'"#,
    )
    .bind(&id)
    .execute(&app.pool)
    .await?;
    let expires = live(app).await?.map(|p| p.expires).unwrap_or_default();
    Ok(json!({"toUser": person(app, &id).await?, "expiresAt": expires}))
}

async fn clear(app: &App, only: Option<&str>) -> AppResult<()> {
    let cleared = sqlx::query(
        r#"update "webServerSettings" set "pendingOwnerId" = null, "pendingOwnerExpiresAt" = null
           where "pendingOwnerId" is not null and ($1::text is null or "pendingOwnerId" = $1)"#,
    )
    .bind(only)
    .execute(&app.pool)
    .await?;
    if cleared.rows_affected() == 0 {
        return bad("No pending ownership transfer found");
    }
    Ok(())
}

pub async fn cancel(app: &App, actor: &Actor) -> AppResult<()> {
    require_owner(app, actor).await?;
    clear(app, None).await
}

pub async fn decline(app: &App, actor: &Actor) -> AppResult<()> {
    clear(app, Some(&actor.id)).await
}

fn refusal(pending: Option<&Pending>, user: &str, still_member: bool) -> Option<&'static str> {
    match pending {
        Some(p) if p.to == user && p.expired => Some("This ownership transfer has expired"),
        Some(p) if p.to == user && still_member => None,
        _ => Some("There is no pending ownership transfer for you"),
    }
}

pub async fn accept(app: &App, actor: &Actor) -> AppResult<Value> {
    let mut tx = app.pool.begin().await?;
    let waiting = pending(&mut tx, true).await?;
    let from: String = sqlx::query_scalar(OWNER).fetch_one(&mut *tx).await?;
    let still_member: bool = sqlx::query_scalar(
        "select exists (select 1 from member m join organization o on o.id = m.organization_id
         where m.user_id = $1 and o.owner_id = $2)",
    )
    .bind(&actor.id)
    .bind(&from)
    .fetch_one(&mut *tx)
    .await?;
    if from == actor.id {
        return bad("You already own this instance");
    }
    if let Some(reason) = refusal(waiting.as_ref(), &actor.id, still_member) {
        return bad(reason);
    }
    let moved: Vec<String> =
        sqlx::query_scalar("update organization set owner_id = $1 where owner_id = $2 returning id")
            .bind(&actor.id)
            .bind(&from)
            .fetch_all(&mut *tx)
            .await?;
    for org in &moved {
        let joined = sqlx::query(
            "update member set role = 'owner' where organization_id = $1 and user_id = $2",
        )
        .bind(org)
        .bind(&actor.id)
        .execute(&mut *tx)
        .await?;
        if joined.rows_affected() == 0 {
            sqlx::query(
                "insert into member (id, organization_id, user_id, role, created_at)
                 values ($1, $2, $3, 'owner', now() at time zone 'utc')",
            )
            .bind(random(21))
            .bind(org)
            .bind(&actor.id)
            .execute(&mut *tx)
            .await?;
        }
    }
    for sql in [
        "update member set role = 'member' where organization_id = any($3) and user_id = $2",
        "update member set role = 'admin' where organization_id = any($3) and role = 'owner' and user_id <> $1",
        r#"update git_provider set "userId" = $1 where "userId" = $2 and "organizationId" = any($3)"#,
        "update invitation set inviter_id = $1 where inviter_id = $2 and status = 'pending' and organization_id = any($3)",
        r#"update backup set "userId" = $1 where "userId" = $2"#,
        r#"update "webServerSettings" set "instanceOwnerId" = $1, "pendingOwnerId" = null, "pendingOwnerExpiresAt" = null"#,
    ] {
        sqlx::query(sql)
            .bind(&actor.id)
            .bind(&from)
            .bind(&moved)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(json!({"organizationsTransferred": moved.len()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_named_member_accepts_in_time() {
        let waiting = |expired| Pending {
            to: "b".into(),
            expires: String::new(),
            expired,
        };
        assert_eq!(refusal(Some(&waiting(false)), "b", true), None);
        assert!(refusal(Some(&waiting(false)), "c", true).is_some());
        assert!(refusal(Some(&waiting(false)), "b", false).is_some());
        assert!(refusal(Some(&waiting(true)), "b", true).is_some());
        assert!(refusal(None, "b", true).is_some());
    }
}
