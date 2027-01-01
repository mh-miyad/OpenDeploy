//! Models that people publish on Hugging Face in the format llama.cpp reads.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::task::JoinSet;

use super::model::{Engine, Model};
use crate::error::{AppError, AppResult, bad};

const HUB: &str = "https://huggingface.co";
/// Of every list, this many are looked at closely. Each takes a request, and there are 500 in 5 minutes.
const MAX_LOOKS: usize = 24;
const KEEP: Duration = Duration::from_secs(900);

static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("OpenDeploy")
        .build()
        .expect("the HTTP client can be built")
});

type Found = HashMap<(String, u64), (Instant, Vec<Model>)>;
static FOUND: LazyLock<Mutex<Found>> = LazyLock::new(Default::default);

async fn get(path: &str, query: &[(&str, &str)]) -> AppResult<Value> {
    let trouble = |e: reqwest::Error| {
        tracing::warn!("Hugging Face: {e}");
        AppError::Remote("Hugging Face cannot be reached right now. Try again later.".into())
    };
    let answer = HTTP
        .get(format!("{HUB}/api/models{path}"))
        .query(query)
        .send()
        .await
        .map_err(trouble)?;
    match answer.status().as_u16() {
        401 | 404 => return Err(AppError::NotFound),
        429 => return bad("Hugging Face allows no more requests for now. Try again in 5 minutes."),
        _ => {}
    }
    let answer = answer.error_for_status().map_err(trouble)?;
    answer.json().await.map_err(trouble)
}

/// Owner and name, which become part of an address and of a script.
fn is_repository(id: &str) -> bool {
    let plain = |part: &str| {
        !part.is_empty()
            && part.len() <= 96
            && !part.starts_with('.')
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    id.split_once('/')
        .is_some_and(|(owner, name)| plain(owner) && plain(name))
}

/// Sizes a model is offered in, the best balance of size and quality first.
const SIZES: [&str; 7] = [
    "q4_k_m", "q4_k_s", "iq4_xs", "q4_0", "q5_k_m", "q6_k", "q8_0",
];

fn best_file(files: &[Value]) -> Option<&Value> {
    let name = |file: &Value| file["rfilename"].as_str().unwrap_or("").to_lowercase();
    let usable = |name: &str| {
        // Files in parts, and the parts that only see pictures or guess ahead, do not run alone.
        !["mmproj", "-of-", "mtp", "draft", "dflash", "imatrix", ".."]
            .iter()
            .any(|part| name.contains(part))
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
    };
    SIZES.iter().find_map(|size| {
        files.iter().find(|file| {
            let name = name(file);
            usable(&name)
                && ["-", ".", "_"]
                    .iter()
                    .any(|before| name.ends_with(&format!("{before}{size}.gguf")))
        })
    })
}

/// Whether it can chat and may be downloaded by everyone.
fn can_chat(entry: &Value) -> bool {
    entry["gated"] == false
        && entry["gguf"]["chat_template"].is_string()
        && !matches!(
            entry["gguf"]["architecture"].as_str(),
            None | Some("clip" | "dflash")
        )
        && entry["siblings"]
            .as_array()
            .is_some_and(|files| best_file(files).is_some())
}

fn read(entry: &Value) -> Option<Model> {
    let id = entry["id"].as_str().filter(|id| is_repository(id))?;
    let hex = |value: &Value, length: usize| {
        value
            .as_str()
            .filter(|s| s.len() == length && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .map(str::to_string)
    };
    if !can_chat(entry) {
        return None;
    }
    let file = best_file(entry["siblings"].as_array()?)?;
    let (path, commit) = (file["rfilename"].as_str()?, hex(&entry["sha"], 40)?);
    let bytes = file["size"].as_u64()?;
    let short = id.rsplit('/').next().unwrap_or(id);
    let short = ["-GGUF", "-gguf"]
        .iter()
        .find_map(|end| short.strip_suffix(end))
        .unwrap_or(short);
    Some(Model {
        id: Cow::Owned(id.into()),
        name: Cow::Owned(short.replace('-', " ")),
        about: Cow::Borrowed(""),
        engine: Engine::LlamaCpp,
        url: Cow::Owned(format!("{HUB}/{id}/resolve/{commit}/{path}")),
        bytes,
        sha256: Cow::Owned(hex(&file["lfs"]["sha256"], 64)?),
        // The file, a context of 8192 tokens, and what the program itself needs.
        memory: bytes / 1_048_576 * 5 / 4 + 500,
        license: entry["cardData"]["license"]
            .as_str()
            .map(|l| l.chars().take(40).collect()),
        downloads: entry["downloads"].as_u64(),
    })
}

pub async fn find(id: &str) -> AppResult<Model> {
    if !is_repository(id) {
        return bad("Choose one of the models.");
    }
    let entry = get(&format!("/{id}"), &[("blobs", "true")]).await?;
    read(&entry).ok_or_else(|| {
        AppError::BadRequest(
            "This model cannot be installed. It needs a free GGUF file in one piece that can chat."
                .into(),
        )
    })
}

/// Chat models for a server with this many MB of memory, the most used first.
pub async fn search(text: &str, memory: u64) -> AppResult<Vec<Model>> {
    let text: String = text.trim().chars().take(80).collect();
    // A parameter takes about 0.6 bytes in the preferred size. The exact file is checked later.
    let billions = (memory.saturating_sub(500) * 4 / 5 * 10 / 6)
        .div_ceil(1000)
        .max(1);
    let key = (text.to_lowercase(), billions);
    if let Some((at, models)) = FOUND.lock().unwrap().get(&key)
        && at.elapsed() < KEEP
    {
        return Ok(models.clone());
    }
    let most = format!("max:{billions}B");
    let list = |task: &'static str| {
        let (text, most) = (text.clone(), most.clone());
        async move {
            let mut query = vec![
                ("filter", "gguf"),
                ("pipeline_tag", task),
                ("sort", "downloads"),
                ("limit", "40"),
                ("num_parameters", most.as_str()),
            ];
            for field in ["gguf", "siblings", "gated", "downloads"] {
                query.push(("expand[]", field));
            }
            if !text.is_empty() {
                query.push(("search", text.as_str()));
            }
            get("", &query).await
        }
    };
    let (text_only, with_pictures) =
        tokio::try_join!(list("text-generation"), list("image-text-to-text"))?;
    let mut entries: Vec<Value> = [text_only, with_pictures]
        .into_iter()
        .filter_map(|list| match list {
            Value::Array(entries) => Some(entries),
            _ => None,
        })
        .flatten()
        .filter(can_chat)
        .collect();
    let downloads = |entry: &Value| entry["downloads"].as_u64().unwrap_or(0);
    entries.sort_by_key(|entry| std::cmp::Reverse(downloads(entry)));
    let mut looks = JoinSet::new();
    for entry in entries.iter().take(MAX_LOOKS) {
        if let Some(id) = entry["id"].as_str().map(str::to_string) {
            looks.spawn(async move { find(&id).await });
        }
    }
    let mut models: Vec<Model> = looks.join_all().await.into_iter().flatten().collect();
    models.sort_by_key(|model| std::cmp::Reverse(model.downloads));
    let mut found = FOUND.lock().unwrap();
    found.retain(|_, (at, _)| at.elapsed() < KEEP);
    found.insert(key, (Instant::now(), models.clone()));
    Ok(models)
}

impl Model {
    pub fn page(&self) -> Option<String> {
        self.downloads.map(|_| format!("{HUB}/{}", self.id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn entry(files: &[&str]) -> Value {
        let files: Vec<Value> = files
            .iter()
            .map(|name| json!({"rfilename": name, "size": 532_517_120, "lfs": {"sha256": "ab".repeat(32)}}))
            .collect();
        json!({
            "id": "unsloth/Qwen3.5-0.8B-GGUF", "gated": false, "sha": "c".repeat(40), "downloads": 5,
            "gguf": {"architecture": "qwen35", "chat_template": "{{ messages }}"},
            "cardData": {"license": "apache-2.0"}, "siblings": files,
        })
    }

    #[test]
    fn the_best_file_is_chosen() {
        let model = read(&entry(&[
            "mmproj-Q4_K_M.gguf",
            "Qwen3.5-0.8B-Q8_0.gguf",
            "Qwen3.5-0.8B-Q4_K_M-00001-of-00002.gguf",
            "Qwen3.5-0.8B-MTP-Q4_K_M.gguf",
            "small/qwen3.5-0.8b-q4_k_m.gguf",
        ]))
        .unwrap();
        assert_eq!(model.name, "Qwen3.5 0.8B");
        assert_eq!(
            model.url,
            format!(
                "{HUB}/unsloth/Qwen3.5-0.8B-GGUF/resolve/{}/small/qwen3.5-0.8b-q4_k_m.gguf",
                "c".repeat(40)
            )
        );
        assert_eq!(model.memory, 1133);
        assert!(read(&entry(&["Qwen3.5-0.8B-BF16.gguf"])).is_none());
    }

    #[test]
    fn nothing_odd_gets_into_the_script() {
        assert!(read(&entry(&["a$(reboot)-Q4_K_M.gguf"])).is_none());
        assert!(read(&entry(&["../a-Q4_K_M.gguf"])).is_none());
        for (field, value) in [
            ("id", json!("unsloth/a;b")),
            ("sha", json!("main")),
            ("gated", json!("auto")),
            (
                "gguf",
                json!({"architecture": "clip", "chat_template": "x"}),
            ),
            ("gguf", json!({"architecture": "qwen35"})),
        ] {
            let mut changed = entry(&["a-Q4_K_M.gguf"]);
            assert!(read(&changed).is_some());
            changed[field] = value;
            assert!(read(&changed).is_none(), "{field}");
        }
        let mut changed = entry(&["a-Q4_K_M.gguf"]);
        changed["siblings"][0]["lfs"]["sha256"] = json!("' ; reboot");
        assert!(read(&changed).is_none());
        for id in ["a", "a/b/c", "../b", "a/..", "a/b c", "/b"] {
            assert!(!is_repository(id), "{id}");
        }
    }
}
