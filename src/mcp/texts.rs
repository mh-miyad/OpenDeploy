//! Hides passwords inside texts that people write, such as Compose files. What only points at a
//! variable stays, so that a model still sees how the services are connected.

use std::sync::LazyLock;

use regex::{Captures, Regex};

use super::REDACTED;

/// Fields that hold a whole file or command.
const FILES: [&str; 9] = [
    "composefile",
    "file",
    "added",
    "content",
    "dockerfile",
    "command",
    "script",
    "patch",
    "traefikconfig",
];

/// A name that promises a secret, up to where its value starts.
static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r#"(?i)([\w.-]*(?:password|passwd|passphrase|secret|credential)[\w.-]*|[\w.-]*(?:token|pass|pwd|key)|[\w.-]*basicauth\.users)["']?\s*[:=]\s*|--[\w-]*(?:password|secret|token|pass|key)["',\s]+"#,
    )
});

/// Values that give nothing away: none, a switch, or a variable without a default.
static HARMLESS: LazyLock<Regex> = LazyLock::new(|| {
    regex(
        r#"(?i)^(?:""|''|["']?(?:true|false|yes|no|\$\$?(?:\w+|\{\w+(?::?\?[^}]*)?\}))["']?)(?:\s*(?:[,\]}#]|$)|\s+-)"#,
    )
});

static VARIABLE: LazyLock<Regex> = LazyLock::new(|| regex(r"^\$(?:\w+|\{\w+\})$"));

/// The password in an address, or a long name in front of the host, which is a token.
static LOGIN: LazyLock<Regex> =
    LazyLock::new(|| regex(r#"(://[^\s/:@"'<>]*:)([^\s/"'<>]+)@|(://)[^\s/:@"'<>]{20,}@"#));

fn regex(text: &str) -> Regex {
    Regex::new(text).expect("a valid pattern")
}

pub fn is_file(field: &str) -> bool {
    FILES.contains(&field.to_lowercase().as_str())
}

pub fn hide_logins(text: &str) -> String {
    LOGIN
        .replace_all(text, |found: &Captures| {
            let start = found.get(1).or(found.get(3)).map_or("", |m| m.as_str());
            match found.get(2) {
                Some(password) if VARIABLE.is_match(password.as_str()) => found[0].to_string(),
                _ => format!("{start}{REDACTED}@"),
            }
        })
        .into_owned()
}

/// What may be shown of a line, and whether its value goes on in the lines below.
fn shown(line: &str) -> (Option<&str>, bool) {
    for found in NAMED.captures_iter(line) {
        let (start, end) = found.get(0).map_or((0, 0), |m| (m.start(), m.end()));
        let name = found.get(1).map_or("", |m| m.as_str()).to_lowercase();
        let value = line[end..].trim();
        // `${NAME:?text}` says what is missing when the variable is not set.
        let is_notice = line[..start].ends_with("${") && value.starts_with('?');
        if value.is_empty()
            || is_notice
            || name == "secrets"
            || name.ends_with("file")
            || HARMLESS.is_match(value)
        {
            continue;
        }
        return (Some(&line[..end]), value.starts_with(['|', '>']));
    }
    (None, false)
}

pub fn hide_passwords(text: &str) -> String {
    let text = hide_logins(text);
    let mut lines: Vec<String> = Vec::new();
    let (mut below, mut in_key) = (None, false);
    for line in text.lines() {
        let indent = line.len() - line.trim_start().len();
        if in_key {
            in_key = !line.contains("-----END");
            continue;
        }
        if below.is_some_and(|above| indent > above || line.trim().is_empty()) {
            continue;
        }
        below = None;
        if line.contains("-----BEGIN") && line.contains("PRIVATE KEY") {
            in_key = !line.contains("-----END");
            lines.push(format!("{}{REDACTED}", &line[..indent]));
            continue;
        }
        let (start, goes_on) = shown(line);
        if goes_on {
            below = Some(indent);
        }
        lines.push(match start {
            Some(start) => format!("{start}{REDACTED}"),
            None => line.to_string(),
        });
    }
    if text.ends_with('\n') {
        lines.push(String::new());
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords_in_a_compose_file_are_hidden() {
        let file = r#"services:
  web:
    image: shop:1
    environment:
      - DATABASE_URL=postgres://shop:hunter2@db:5432/shop
      - CACHE_URL=redis://:${REDIS_PASSWORD}@cache:6379
      - "API_KEY=abc def"
      - NODE_ENV=production
    command: serve --admin-token abc --port 80
  db:
    image: postgres:18
    environment: {POSTGRES_USER: shop, POSTGRES_PASSWORD: hunter2, OTHER: x}
  cache:
    command: ["redis-server", "--requirepass", "hunter2"]
    environment:
      SIGNING_KEY: |
        first line

        second line
      AFTER: kept
secrets:
  db_password:
    external: true
"#;
        let expected = r#"services:
  web:
    image: shop:1
    environment:
      - DATABASE_URL=postgres://shop:[hidden]@db:5432/shop
      - CACHE_URL=redis://:${REDIS_PASSWORD}@cache:6379
      - "API_KEY=[hidden]
      - NODE_ENV=production
    command: serve --admin-token [hidden]
  db:
    image: postgres:18
    environment: {POSTGRES_USER: shop, POSTGRES_PASSWORD: [hidden]
  cache:
    command: ["redis-server", "--requirepass", "[hidden]
    environment:
      SIGNING_KEY: [hidden]
      AFTER: kept
secrets:
  db_password:
    external: true
"#;
        assert_eq!(hide_passwords(file), expected);
    }

    #[test]
    fn what_gives_nothing_away_stays() {
        for line in [
            "POSTGRES_PASSWORD: ${DB_PASSWORD}",
            r#"- "POSTGRES_PASSWORD=${DB_PASSWORD:?set it}""#,
            "POSTGRES_PASSWORD_FILE: /run/secrets/db",
            r#"ALLOW_EMPTY_PASSWORD: "yes""#,
            "{A_PASSWORD: $A, B: 1}",
            "API_KEY=",
            r#"test: ["CMD", "mysqladmin", "ping", "-p$$MYSQL_ROOT_PASSWORD"]"#,
            "command: redis-server --requirepass ${PASSWORD} --appendonly yes",
            "image: registry.example.com:5000/shop@sha256:0123456789abcdef",
            "https://example.com/path?page=2",
        ] {
            assert_eq!(hide_passwords(line), line);
        }
    }

    #[test]
    fn defaults_and_second_values_are_not_overlooked() {
        for (line, expected) in [
            (
                "DB_PASSWORD: ${DB_PASSWORD:-hunter2}",
                "DB_PASSWORD: [hidden]",
            ),
            (
                "URL: ${DB_PASSWORD:-hunter2}",
                "URL: ${DB_PASSWORD:[hidden]",
            ),
            (
                "{A_PASSWORD: $A, B_PASSWORD: hunter2}",
                "{A_PASSWORD: $A, B_PASSWORD: [hidden]",
            ),
            (
                "url: https://0123456789abcdef0123@github.com/a/b",
                "url: https://[hidden]@github.com/a/b",
            ),
            ("amqp://app:p@ss@queue/", "amqp://app:[hidden]@queue/"),
            (
                "- traefik.http.middlewares.a.basicauth.users=admin:$$2y$$05$$abc",
                "- traefik.http.middlewares.a.basicauth.users=[hidden]",
            ),
        ] {
            assert_eq!(hide_passwords(line), expected);
        }
    }

    #[test]
    fn private_keys_are_hidden() {
        let file = "a: 1\n-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\nb: 2";
        assert_eq!(hide_passwords(file), "a: 1\n[hidden]\nb: 2");
    }
}
