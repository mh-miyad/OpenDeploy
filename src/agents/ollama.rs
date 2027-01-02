//! Models of the Ollama library. Its files have the same format as those on Hugging Face, so llama.cpp
//! runs them directly, without Ollama.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use regex::Regex;
use reqwest::header;
use serde_json::Value;
use tokio::task::JoinSet;

use super::hardware::QUICK;
use super::hub::{self, HTTP};
use super::model::{Engine, Model};
use crate::error::{AppError, AppResult, bad};

const SITE: &str = "https://ollama.com";
const FILES: &str = "https://registry.ollama.ai/v2/library";
pub const PREFIX: &str = "ollama:";
const KEEP: Duration = Duration::from_secs(3600);
const MAX_LOOKS: usize = 40;
const MAX_FOUND: usize = 24;
/// Widely used, but their files have no template (see `has_template`).
const NO_TEMPLATE: [&str; 6] = [
    "codegemma",
    "codellama",
    "glm-ocr",
    "llava",
    "nemotron-3-nano",
    "orca-mini",
];
/// The words a model knows come before its template, and can take this much.
const MAX_HEADER: usize = 32 * 1024 * 1024;

fn trouble(e: reqwest::Error) -> AppError {
    tracing::warn!("Ollama: {e}");
    AppError::Remote("The Ollama library cannot be reached right now. Try again later.".into())
}

async fn get(url: &str) -> AppResult<reqwest::Response> {
    let answer = HTTP
        .get(url)
        .header(
            header::ACCEPT,
            "application/vnd.docker.distribution.manifest.v2+json, */*",
        )
        .send()
        .await
        .map_err(trouble)?;
    match answer.status().as_u16() {
        400 | 401 | 404 => Err(AppError::NotFound),
        _ => answer.error_for_status().map_err(trouble),
    }
}

fn is_plain(part: &str) -> bool {
    !part.is_empty()
        && part.len() <= 96
        && !part.starts_with('.')
        && part
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// Name and tag of an id such as `ollama:qwen3:4b`.
fn parts(id: &str) -> Option<(&str, &str)> {
    let id = id.strip_prefix(PREFIX)?;
    let (name, tag) = id.split_once(':').unwrap_or((id, "latest"));
    (is_plain(name) && is_plain(tag)).then_some((name, tag))
}

#[derive(Clone, Debug, PartialEq)]
struct Entry {
    name: String,
    about: String,
    sizes: Vec<String>,
    pulls: Option<u64>,
    updated: Option<String>,
}

fn count(text: &str) -> Option<u64> {
    let text = text.replace(',', "");
    let (number, times) = match text.chars().last()? {
        'K' => (&text[..text.len() - 1], 1e3),
        'M' => (&text[..text.len() - 1], 1e6),
        'B' => (&text[..text.len() - 1], 1e9),
        _ => (&text[..], 1.0),
    };
    Some((number.parse::<f64>().ok()? * times) as u64)
}

/// The chat models on the page of the library. There is no other list of them.
fn entries(page: &str) -> Vec<Entry> {
    static PATTERNS: LazyLock<[Regex; 4]> = LazyLock::new(|| {
        [
            r#"(?s)<p class="max-w-lg[^"]*">(.*?)</p>"#,
            r">\s*(e?\d+(?:\.\d+)?[bm])\s*</span>",
            r"(?s)<span\s*>\s*([\d.,]+[KMB]?)\s*</span>\s*<span[^>]*>(?:&nbsp;|\s)*Pulls",
            r#"title="([A-Z][a-z]{2} \d{1,2}, \d{4}) "#,
        ]
        .map(|pattern| Regex::new(pattern).expect("a valid pattern"))
    });
    let [about, size, pulls, updated] = &*PATTERNS;
    page.split(r#"<a href="/library/"#)
        .skip(1)
        .filter_map(|block| {
            let name = block.split('"').next().filter(|name| is_plain(name))?;
            let first = |pattern: &Regex| Some(pattern.captures(block)?[1].trim().to_string());
            let sizes: Vec<String> = size.captures_iter(block).map(|c| c[1].into()).collect();
            let cloud_only = sizes.is_empty() && block.contains(">cloud<");
            (!cloud_only && !block.contains(">embedding<")).then(|| Entry {
                name: name.into(),
                about: first(about)
                    .unwrap_or_default()
                    .replace("&#39;", "'")
                    .replace("&#34;", "\"")
                    .replace("&quot;", "\"")
                    .replace("&lt;", "<")
                    .replace("&gt;", ">")
                    .replace("&amp;", "&"),
                sizes,
                pulls: first(pulls).and_then(|text| count(&text)),
                updated: first(updated)
                    .and_then(|day| chrono::NaiveDate::parse_from_str(&day, "%b %d, %Y").ok())
                    .map(|day| day.to_string()),
            })
        })
        .collect()
}

/// MB of memory a size such as `1.7b` or `270m` roughly needs.
fn estimate(size: &str) -> u64 {
    let size = size.trim_start_matches('e');
    let (number, unit) = size.split_at(size.len().saturating_sub(1));
    let number: f64 = number.parse().unwrap_or(f64::MAX);
    ((number * if unit == "m" { 0.6 } else { 600.0 }) as u64).saturating_add(500)
}

fn read(name: &str, tag: &str, manifest: &Value) -> Option<Model> {
    let layers = manifest["layers"].as_array()?;
    let kind = |layer: &&Value, end: &str| {
        layer["mediaType"]
            .as_str()
            .is_some_and(|kind| kind.ends_with(end))
    };
    let file = layers.iter().find(|layer| kind(layer, ".image.model"))?;
    let digest = file["digest"].as_str()?;
    let sha256 = hub::hex(digest.strip_prefix("sha256:")?, 64)?;
    let bytes = file["size"].as_u64()?;
    let mut shown = name.to_string();
    shown[..1].make_ascii_uppercase();
    if tag != "latest" {
        shown += &format!(" {}", tag.to_uppercase());
    }
    Some(Model {
        id: Cow::Owned(format!("{PREFIX}{name}:{tag}")),
        name: Cow::Owned(shown),
        about: Cow::Borrowed(""),
        engine: Engine::LlamaCpp,
        url: Cow::Owned(format!("{FILES}/{name}/blobs/{digest}")),
        bytes,
        sha256: Cow::Owned(sha256),
        memory: hub::memory(bytes),
        license: None,
        downloads: None,
        published: None,
        page: Some(format!("{SITE}/library/{name}")),
    })
}

async fn look(name: &str, tag: &str) -> AppResult<Model> {
    let manifest: Value = get(&format!("{FILES}/{name}/manifests/{tag}"))
        .await?
        .json()
        .await
        .map_err(trouble)?;
    let model = read(name, tag, &manifest).ok_or(AppError::NotFound)?;
    let about = manifest["config"]["digest"]
        .as_str()
        .filter(|d| {
            d.strip_prefix("sha256:")
                .is_some_and(|d| hub::hex(d, 64).is_some())
        })
        .ok_or(AppError::NotFound)?;
    let about: Value = get(&format!("{FILES}/{name}/blobs/{about}"))
        .await?
        .json()
        .await
        .map_err(trouble)?;
    match about["model_family"].as_str() {
        Some(kind) if hub::runs(kind) => Ok(model),
        _ => bad(hub::UNKNOWN_KIND),
    }
}

/// Some files leave it to Ollama to put a conversation into words. Alone they only babble.
async fn has_template(url: &str) -> AppResult<bool> {
    const KEY: &[u8] = b"tokenizer.chat_template";
    let mut answer = HTTP
        .get(url)
        .header(header::RANGE, format!("bytes=0-{MAX_HEADER}"))
        .timeout(Duration::from_secs(90))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(trouble)?;
    let (mut seen, mut total) = (Vec::new(), 0);
    while let Some(piece) = answer.chunk().await.map_err(trouble)? {
        seen.extend_from_slice(&piece);
        total += piece.len();
        if seen.windows(KEY.len()).any(|part| part == KEY) {
            return Ok(true);
        }
        if total > MAX_HEADER {
            break;
        }
        seen.drain(..seen.len().saturating_sub(KEY.len()));
    }
    Ok(false)
}

pub async fn find(id: &str) -> AppResult<Model> {
    let Some((name, tag)) = parts(id) else {
        return bad("Choose one of the models.");
    };
    let model = look(name, tag).await?;
    match has_template(&model.url).await? {
        true => Ok(model),
        false => bad("This model only runs inside Ollama. Look for it on Hugging Face instead."),
    }
}

type Kept<K, V> = LazyLock<Mutex<HashMap<K, (Instant, Vec<V>)>>>;
static FOUND: Kept<(String, bool, u64), Model> = LazyLock::new(Default::default);
static LIBRARY: Kept<bool, Entry> = LazyLock::new(Default::default);

async fn library(newest: bool) -> AppResult<Vec<Entry>> {
    if let Some((at, entries)) = LIBRARY.lock().unwrap().get(&newest)
        && at.elapsed() < KEEP
    {
        return Ok(entries.clone());
    }
    let order = if newest { "newest" } else { "popular" };
    let page = get(&format!("{SITE}/library?sort={order}"))
        .await?
        .text()
        .await
        .map_err(trouble)?;
    let entries = entries(&page);
    if entries.is_empty() {
        tracing::warn!("the page of the Ollama library has changed");
        return bad(
            "The list of Ollama models cannot be read right now. Enter a name such as qwen3:4b instead.",
        );
    }
    let kept = (Instant::now(), entries.clone());
    LIBRARY.lock().unwrap().insert(newest, kept);
    Ok(entries)
}

/// Sizes to offer on a server with this much memory: the largest quick one first, then the smallest
/// slow one.
fn tags(sizes: &[String], memory: u64) -> Vec<&str> {
    let mut tags: Vec<&str> = sizes.iter().map(String::as_str).collect();
    tags.retain(|size| estimate(size) <= memory);
    tags.sort_by_key(|size| match estimate(size) {
        quick if quick <= QUICK => (false, QUICK - quick),
        slow => (true, slow),
    });
    if sizes.is_empty() {
        tags.push("latest");
    }
    tags
}

async fn suited(entry: Entry, memory: u64) -> Option<Model> {
    let tags = tags(&entry.sizes, memory);
    for tag in tags.into_iter().take(2) {
        match look(&entry.name, tag).await {
            Ok(model) if model.memory <= memory => {
                return Some(Model {
                    about: Cow::Owned(entry.about),
                    downloads: entry.pulls,
                    published: entry.updated,
                    ..model
                });
            }
            Ok(_) => {}
            Err(_) => return None,
        }
    }
    None
}

pub async fn search(text: &str, newest: bool, memory: u64) -> AppResult<Vec<Model>> {
    let text: String = text.trim().to_lowercase().chars().take(80).collect();
    let key = (text.clone(), newest, memory / 1024);
    if let Some((at, models)) = FOUND.lock().unwrap().get(&key)
        && at.elapsed() < KEEP
    {
        return Ok(models.clone());
    }
    let mut looks = JoinSet::new();
    let fitting = library(newest).await?.into_iter().filter(|entry| {
        let all = format!("{} {}", entry.name, entry.about).to_lowercase();
        text.split_whitespace().all(|word| all.contains(word))
            && !NO_TEMPLATE.contains(&entry.name.as_str())
            && (entry.sizes.is_empty() || entry.sizes.iter().any(|s| estimate(s) <= memory))
    });
    for (place, entry) in fitting.take(MAX_LOOKS).enumerate() {
        looks.spawn(async move { Some((place, suited(entry, memory).await?)) });
    }
    let mut found: Vec<(usize, Model)> = looks.join_all().await.into_iter().flatten().collect();
    found.sort_by_key(|(place, _)| *place);
    let models: Vec<Model> = found
        .into_iter()
        .map(|(_, model)| model)
        .take(MAX_FOUND)
        .collect();
    // Nothing found can also mean that the library did not answer.
    if models.is_empty() {
        return Ok(models);
    }
    let mut kept = FOUND.lock().unwrap();
    kept.retain(|_, (at, _)| at.elapsed() < KEEP);
    kept.insert(key, (Instant::now(), models.clone()));
    Ok(models)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PAGE: &str = r#"<ul>
      <a href="/library/llama3.2" class="group"><p class="max-w-lg text-md">Meta&#39;s small models. </p>
        <span class="text-indigo-600">tools</span><span class="text-blue-600">1b</span><span class="text-blue-600">3b</span>
        <span >90.9M</span> <span class="hidden sm:flex">&nbsp;Pulls</span><span title="Sep 25, 2024 9:09 PM UTC"></span></a>
      <a href="/library/nomic-embed-text"><span>embedding</span><span>137m</span></a>
      <a href="/library/kimi-k3.2-flash"><span class="a">cloud</span><span >3,063</span> <span>&nbsp;Pulls</span></a>
      <a href="/library/a;b"><span>1b</span></a>
      <a href="/library/gemma4"><span class="a">cloud</span><span>e2b</span><span>31b</span></a></ul>"#;

    #[test]
    fn the_library_lists_what_runs_here() {
        let found = entries(PAGE);
        assert_eq!(
            found[0],
            Entry {
                name: "llama3.2".into(),
                about: "Meta's small models.".into(),
                sizes: vec!["1b".into(), "3b".into()],
                pulls: Some(90_900_000),
                updated: Some("2024-09-25".into()),
            }
        );
        let names: Vec<&str> = found.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["llama3.2", "gemma4"]);
        assert_eq!(found[1].sizes, ["e2b", "31b"]);
        assert_eq!(
            (count("3,063"), count("12K"), count("x")),
            (Some(3063), Some(12_000), None)
        );
        assert_eq!(
            (estimate("270m"), estimate("1.7b"), estimate("e2b")),
            (662, 1520, 1700)
        );
    }

    #[test]
    fn a_server_gets_a_size_that_answers_quickly() {
        let sizes = ["1.5b", "8b", "14b", "32b"].map(String::from);
        assert_eq!(tags(&sizes, 16_000), ["8b", "1.5b", "14b"]);
        assert_eq!(tags(&sizes[2..], 16_000), ["14b"]);
        assert!(tags(&sizes[3..], 16_000).is_empty());
        assert_eq!(tags(&[], 16_000), ["latest"]);
    }

    #[test]
    fn a_file_is_taken_by_its_checksum() {
        let sum = "ab".repeat(32);
        let manifest = |digest: &str| {
            json!({"layers": [
                {"mediaType": "application/vnd.ollama.image.projector", "size": 1, "digest": "sha256:00"},
                {"mediaType": "application/vnd.ollama.image.model", "size": 522_640_096, "digest": digest},
            ]})
        };
        let model = read("qwen3", "0.6b", &manifest(&format!("sha256:{sum}"))).unwrap();
        assert_eq!(
            (&*model.id, &*model.name),
            ("ollama:qwen3:0.6b", "Qwen3 0.6B")
        );
        assert_eq!(model.url, format!("{FILES}/qwen3/blobs/sha256:{sum}"));
        assert_eq!(model.sha256, sum);
        assert!(read("qwen3", "0.6b", &manifest("sha256:' ; reboot")).is_none());
        assert_eq!(parts("ollama:qwen3"), Some(("qwen3", "latest")));
        for id in [
            "qwen3:4b",
            "ollama:a b:c",
            "ollama:../a",
            "ollama:a:b:c",
            "ollama::",
            "ollama:a/b",
        ] {
            assert_eq!(parts(id), None, "{id}");
        }
    }
}
