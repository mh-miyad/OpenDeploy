//! Connection addresses of the databases that run inside a Compose service. They are read from the
//! running containers, so they are right wherever the Compose file came from.

use serde_json::{Value, json};

use crate::access::Actor;
use crate::api::Input;
use crate::compose_file::SHARED;
use crate::dns::encode;
use crate::error::{AppError, AppResult};
use crate::util::quote;
use crate::{App, compose, servers};

const MASK: &str = "••••••••";
/// A shorter password can be guessed from the internet, where nothing slows the guessing down.
const SAFE_LENGTH: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Engine {
    SqlServer,
    Postgres,
    Mysql,
    Mariadb,
    Mongo,
    Redis,
    Valkey,
    ClickHouse,
}

impl Engine {
    fn of(image: &str) -> Option<Self> {
        let path = image.split('@').next().unwrap_or("");
        let (folder, last) = path.rsplit_once('/').unwrap_or(("", path));
        Some(match last.split(':').next().unwrap_or("") {
            "server" if folder.ends_with("mssql") => Self::SqlServer,
            "azure-sql-edge" => Self::SqlServer,
            "postgres" | "postgis" | "pgvector" | "timescaledb" | "timescaledb-ha" => {
                Self::Postgres
            }
            "mysql" | "mysql-server" | "percona" | "percona-server" => Self::Mysql,
            "mariadb" => Self::Mariadb,
            "mongo" | "mongodb-community-server" => Self::Mongo,
            "redis" | "redis-stack" | "redis-stack-server" => Self::Redis,
            "valkey" => Self::Valkey,
            "clickhouse" | "clickhouse-server" => Self::ClickHouse,
            _ => return None,
        })
    }

    fn label(self) -> &'static str {
        match self {
            Self::SqlServer => "SQL Server",
            Self::Postgres => "PostgreSQL",
            Self::Mysql => "MySQL",
            Self::Mariadb => "MariaDB",
            Self::Mongo => "MongoDB",
            Self::Redis => "Redis",
            Self::Valkey => "Valkey",
            Self::ClickHouse => "ClickHouse",
        }
    }

    fn port(self) -> u16 {
        match self {
            Self::SqlServer => 1433,
            Self::Postgres => 5432,
            Self::Mysql | Self::Mariadb => 3306,
            Self::Mongo => 27017,
            Self::Redis | Self::Valkey => 6379,
            Self::ClickHouse => 8123,
        }
    }
}

#[derive(Debug, PartialEq)]
struct Login {
    user: String,
    password: Option<String>,
    database: Option<String>,
}

fn strings(list: &Value) -> Vec<&str> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

/// Who may sign in, by the variables that made the database when it was new.
fn login(engine: Engine, container: &Value) -> Login {
    let env = strings(&container["Config"]["Env"]);
    let get = |names: &[&str]| {
        names.iter().find_map(|name| {
            env.iter()
                .find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
                .filter(|value| !value.is_empty())
                .map(str::to_string)
        })
    };
    let or = |value: Option<String>, other: &str| value.unwrap_or_else(|| other.into());
    match engine {
        Engine::SqlServer => {
            let database = get(&["MSSQL_DB"]);
            match (&database, get(&["MSSQL_USER"]), get(&["MSSQL_PASSWORD"])) {
                (Some(_), Some(user), Some(password)) => Login {
                    user,
                    password: Some(password),
                    database,
                },
                _ => Login {
                    user: "sa".into(),
                    password: get(&["MSSQL_SA_PASSWORD", "SA_PASSWORD"]),
                    database: Some(or(database, "master")),
                },
            }
        }
        Engine::Postgres => {
            let user = or(get(&["POSTGRES_USER"]), "postgres");
            Login {
                password: get(&["POSTGRES_PASSWORD"]),
                database: Some(or(get(&["POSTGRES_DB"]), &user)),
                user,
            }
        }
        Engine::Mysql | Engine::Mariadb => {
            let database = get(&["MARIADB_DATABASE", "MYSQL_DATABASE"]);
            match get(&["MARIADB_USER", "MYSQL_USER"]) {
                Some(user) => Login {
                    user,
                    password: get(&["MARIADB_PASSWORD", "MYSQL_PASSWORD"]),
                    database,
                },
                None => Login {
                    user: "root".into(),
                    password: get(&["MARIADB_ROOT_PASSWORD", "MYSQL_ROOT_PASSWORD"]),
                    database,
                },
            }
        }
        Engine::Mongo => Login {
            user: or(get(&["MONGO_INITDB_ROOT_USERNAME"]), ""),
            password: get(&["MONGO_INITDB_ROOT_PASSWORD"]),
            database: None,
        },
        Engine::Redis | Engine::Valkey => {
            let command = strings(&container["Config"]["Cmd"]).join(" ");
            let words: Vec<&str> = command.split_whitespace().collect();
            let given = words
                .iter()
                .position(|word| *word == "--requirepass")
                .and_then(|at| words.get(at + 1))
                .map(|word| word.trim_matches(['"', '\'']))
                // The name of a variable says nothing about its value.
                .filter(|word| !word.is_empty() && !word.contains('$'));
            Login {
                user: "default".into(),
                password: given
                    .map(str::to_string)
                    .or_else(|| get(&["REDIS_PASSWORD", "VALKEY_PASSWORD"])),
                database: None,
            }
        }
        Engine::ClickHouse => Login {
            user: or(get(&["CLICKHOUSE_USER"]), "default"),
            password: get(&["CLICKHOUSE_PASSWORD"]),
            database: Some(or(get(&["CLICKHOUSE_DB"]), "default")),
        },
    }
}

/// A value inside a .NET connection string.
fn net_value(value: &str) -> String {
    match value.contains([';', '=', '"', '\'', ' ']) {
        true => format!("\"{}\"", value.replace('"', "\"\"")),
        false => value.into(),
    }
}

/// The ways to write the address, as (label, text).
fn addresses(
    engine: Engine,
    login: &Login,
    host: &str,
    port: u16,
    hidden: bool,
) -> Vec<(&'static str, String)> {
    let password = login.password.as_deref();
    let in_url = match (password, hidden) {
        (None, _) => String::new(),
        (Some(_), true) => format!(":{MASK}"),
        (Some(password), false) => format!(":{}", encode(password)),
    };
    let sign_in = match (login.user.as_str(), password) {
        ("", _) => String::new(),
        ("default", None) => String::new(),
        (user, _) => format!("{}{in_url}@", encode(user)),
    };
    let database = login.database.as_deref().unwrap_or("");
    let place = format!("{sign_in}{host}:{port}");
    let named = format!("{place}/{}", encode(database));
    match engine {
        Engine::SqlServer => {
            let password = match (password, hidden) {
                (None, _) => String::new(),
                (Some(_), true) => MASK.into(),
                (Some(password), false) => net_value(password),
            };
            vec![
                (
                    ".NET",
                    format!(
                        "Server={host},{port};Database={};User Id={};Password={password};Encrypt=True;TrustServerCertificate=True",
                        net_value(database),
                        net_value(&login.user)
                    ),
                ),
                (
                    "URL",
                    format!("mssql://{named}?encrypt=true&trustServerCertificate=true"),
                ),
            ]
        }
        Engine::Postgres => vec![("URL", format!("postgresql://{named}"))],
        Engine::Mysql => vec![("URL", format!("mysql://{named}"))],
        Engine::Mariadb => vec![("URL", format!("mariadb://{named}"))],
        Engine::Mongo if sign_in.is_empty() => {
            vec![("URL", format!("mongodb://{place}/?directConnection=true"))]
        }
        Engine::Mongo => vec![(
            "URL",
            format!("mongodb://{place}/?authSource=admin&directConnection=true"),
        )],
        Engine::Redis | Engine::Valkey => vec![("URL", format!("redis://{place}"))],
        Engine::ClickHouse => vec![("URL", format!("http://{named}"))],
    }
}

/// The port of the server that leads to the database, unless only the server itself can use it.
fn public_port(container: &Value, inside: u16) -> Option<u16> {
    let inside = format!("{inside}/tcp");
    // Docker lists the ports in use only while the container runs.
    container["NetworkSettings"]["Ports"][&inside]
        .as_array()
        .or_else(|| container["HostConfig"]["PortBindings"][&inside].as_array())?
        .iter()
        .filter(
            |b| !matches!(b["HostIp"].as_str(), Some(ip) if ip == "::1" || ip.starts_with("127.")),
        )
        .find_map(|b| b["HostPort"].as_str()?.parse().ok())
}

fn describe(container: &Value, server: Option<&str>) -> Option<Value> {
    let engine = Engine::of(container["Config"]["Image"].as_str()?)?;
    let login = login(engine, container);
    let swarm = container["Config"]["Labels"]["com.docker.swarm.service.name"].as_str();
    let own = own_name(container);
    let service = service(container);
    let shared = container["NetworkSettings"]["Networks"][SHARED].is_object();
    // Several projects may have a service called "db" in the shared network, but names of containers
    // exist only once.
    let host = match shared {
        true => swarm.unwrap_or(own),
        false => service,
    };
    let links = |host: &str, port: u16| -> Value {
        let shown = addresses(engine, &login, host, port, true);
        addresses(engine, &login, host, port, false)
            .into_iter()
            .zip(shown)
            .map(|((label, value), (_, masked))| {
                json!({"label": label, "value": value, "masked": masked})
            })
            .collect()
    };
    let public = public_port(container, engine.port());
    let is_weak = login
        .password
        .as_ref()
        .is_none_or(|password| password.chars().count() < SAFE_LENGTH);
    Some(json!({
        "service": service,
        "label": engine.label(),
        "user": login.user,
        "password": login.password,
        "database": login.database,
        "host": host,
        "port": engine.port(),
        "shared": shared,
        "links": links(host, engine.port()),
        "publicPort": public,
        "publicLinks": match (public, server) {
            (Some(port), Some(server)) => links(server, port),
            _ => json!([]),
        },
        "weak": public.is_some() && is_weak,
    }))
}

/// While Compose replaces a container, the new one is called `cbd3ab0df113_name` for some seconds.
fn own_name(container: &Value) -> &str {
    let name = container["Name"].as_str().unwrap_or("");
    let name = name.trim_start_matches('/');
    let is_id = |id: &str| id.len() == 12 && id.chars().all(|c| c.is_ascii_hexdigit());
    match name.split_once('_') {
        Some((id, rest)) if is_id(id) && !rest.is_empty() => rest,
        _ => name,
    }
}

fn service(container: &Value) -> &str {
    let labels = &container["Config"]["Labels"];
    [
        "com.docker.compose.service",
        "com.docker.swarm.service.name",
    ]
    .into_iter()
    .find_map(|name| labels[name].as_str().filter(|text| !text.is_empty()))
    .unwrap_or_else(|| own_name(container))
}

/// One container per service, a running one if there is one. Docker lists the newest first, which
/// would change places on the page with every restart.
fn in_order(containers: &mut Vec<Value>) {
    containers.sort_by_key(|c| (service(c).to_string(), c["State"]["Running"] != true));
    containers.dedup_by(|a, b| service(a) == service(b));
}

pub async fn read(app: &App, actor: &Actor, i: &Input) -> AppResult<Value> {
    let s = compose::load(app, actor, &i.text("composeId")).await?;
    let (_, target) = servers::reach(app, actor, s.server_id()).await?;
    let name = quote(s.app_name()?);
    let list = match compose::is_stack(&s) {
        true => format!("docker ps -q --filter label=com.docker.stack.namespace={name}"),
        // Stopped ones too, so that the addresses stay on the page while a database restarts.
        false => format!(
            "docker ps -aq --filter label=com.docker.compose.project={name} --filter label=com.docker.compose.oneoff=False"
        ),
    };
    // A container that ends in between is missing from the answer, which is no reason to fail.
    let text = target
        .root(&format!(
            "{list} | xargs -r docker inspect 2>/dev/null || true"
        ))
        .await?
        .ok()?;
    if text.trim().is_empty() {
        return Ok(json!([]));
    }
    let mut containers: Vec<Value> = serde_json::from_str(&text)
        .map_err(|_| AppError::Remote("Docker did not describe the containers.".into()))?;
    in_order(&mut containers);
    let server = Some(s.server_id()).filter(|id| *id != "local");
    let address = servers::address(app, server).await?;
    Ok(containers
        .iter()
        .filter_map(|container| describe(container, address.as_deref()))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn container(image: &str, env: &[&str]) -> Value {
        json!({
            "Name": "/shop-db-1",
            "Config": {"Image": image, "Env": env, "Labels": {"com.docker.compose.service": "db"}},
            "NetworkSettings": {"Ports": {}, "Networks": {"shop_default": {}}},
        })
    }

    #[test]
    fn every_service_is_listed_once_in_the_same_order() {
        let named = |name: &str, service: &str, running: bool| {
            json!({
                "Name": name, "State": {"Running": running},
                "Config": {"Labels": {"com.docker.compose.service": service}},
            })
        };
        let mut all = vec![
            named("/old_db", "db", false),
            named("/db", "db", true),
            named("/cache", "cache", false),
        ];
        in_order(&mut all);
        let names: Vec<_> = all.iter().map(|c| c["Name"].as_str().unwrap()).collect();
        assert_eq!(names, ["/cache", "/db"]);
    }

    #[test]
    fn a_name_is_known_while_compose_replaces_the_container() {
        for (name, own) in [
            ("/cbd3ab0df113_mssql-server", "mssql-server"),
            ("/mssql-server", "mssql-server"),
            ("/my_shop_db", "my_shop_db"),
            ("/cbd3ab0df113_", "cbd3ab0df113_"),
        ] {
            assert_eq!(own_name(&json!({"Name": name})), own);
        }
    }

    #[test]
    fn a_stopped_database_keeps_its_port() {
        let stopped = json!({
            "NetworkSettings": {"Ports": {}},
            "HostConfig": {"PortBindings": {"1433/tcp": [{"HostIp": "", "HostPort": "1433"}]}},
        });
        assert_eq!(public_port(&stopped, 1433), Some(1433));
        assert_eq!(public_port(&stopped, 5432), None);
    }

    #[test]
    fn databases_are_known_by_their_image() {
        for (image, engine) in [
            (
                "mcr.microsoft.com/mssql/server:2022-latest",
                Some(Engine::SqlServer),
            ),
            ("postgres:18", Some(Engine::Postgres)),
            (
                "registry.example.com:5000/pgvector/pgvector:pg18",
                Some(Engine::Postgres),
            ),
            ("valkey/valkey@sha256:abc", Some(Engine::Valkey)),
            ("clickhouse/clickhouse-server", Some(Engine::ClickHouse)),
            ("prometheuscommunity/postgres-exporter", None),
            ("example/server:1", None),
        ] {
            assert_eq!(Engine::of(image), engine, "{image}");
        }
    }

    #[test]
    fn sql_server_gets_both_addresses() {
        let mut c = container(
            "mcr.microsoft.com/mssql/server:2022-latest",
            &["ACCEPT_EULA=Y", "MSSQL_SA_PASSWORD=pa;ss@1"],
        );
        let d = describe(&c, Some("203.0.113.7")).unwrap();
        assert_eq!(d["host"], "db");
        assert_eq!(d["shared"], false);
        assert_eq!(d["publicPort"], Value::Null);
        assert_eq!(d["publicLinks"], json!([]));
        assert_eq!(d["weak"], false);
        assert_eq!(
            d["links"][0]["value"],
            "Server=db,1433;Database=master;User Id=sa;Password=\"pa;ss@1\";Encrypt=True;TrustServerCertificate=True"
        );
        assert_eq!(
            d["links"][1]["value"],
            "mssql://sa:pa%3Bss%401@db:1433/master?encrypt=true&trustServerCertificate=true"
        );
        for link in d["links"].as_array().unwrap() {
            assert!(!link["masked"].as_str().unwrap().contains("pa"));
        }

        c["NetworkSettings"] = json!({
            "Networks": {"dokploy-network": {}},
            "Ports": {"1433/tcp": [{"HostIp": "127.0.0.1", "HostPort": "9"}, {"HostIp": "0.0.0.0", "HostPort": "14330"}]},
        });
        let d = describe(&c, Some("203.0.113.7")).unwrap();
        assert_eq!(d["host"], "shop-db-1");
        assert_eq!(d["publicPort"], 14330);
        assert_eq!(d["weak"], true);
        let url = d["publicLinks"][1]["value"].as_str().unwrap();
        assert!(url.contains("@203.0.113.7:14330/"), "{url}");
    }

    #[test]
    fn other_databases_are_read_from_their_variables() {
        let url = |c: &Value| {
            let d = describe(c, None).unwrap();
            d["links"][0]["value"].as_str().unwrap().to_string()
        };
        assert_eq!(
            url(&container(
                "postgres:18",
                &["POSTGRES_PASSWORD=x", "POSTGRES_USER=me"]
            )),
            "postgresql://me:x@db:5432/me"
        );
        assert_eq!(
            url(&container(
                "mysql:8",
                &["MYSQL_ROOT_PASSWORD=x", "MYSQL_DATABASE=shop"]
            )),
            "mysql://root:x@db:3306/shop"
        );
        assert_eq!(
            url(&container("mongo:8", &[])),
            "mongodb://db:27017/?directConnection=true"
        );
        let mut valkey = container("valkey/valkey:9", &[]);
        assert_eq!(url(&valkey), "redis://db:6379");
        valkey["Config"]["Cmd"] = json!(["valkey-server", "--requirepass", "x"]);
        assert_eq!(url(&valkey), "redis://default:x@db:6379");
    }
}
