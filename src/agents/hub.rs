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

/// The kinds of chat models that the version of llama.cpp in `model.rs` knows. New ones appear on
/// Hugging Face before it can run them.
const KINDS: &str = "
    afmoe aion apertus arcee arctic arwkv7 baichuan bailingmoe bailingmoe2 bailingmoe3 beam
    bienenelfe1 bitnet bloom chameleon chatglm clef clef-omni clef2 clover_moe codeshell cogvlm
    cohere2 cohere2moe command-r dbrx deci deepseek deepseek2 deepseek32 deepseek4 deepseek41
    domynedge dots1 dots3note ergo ernie4_5 ernie4_5-moe exaone exaone-moe exaone4 falcon
    falcon-h1 flint gemma gemma2 gemma3 gemma3n gemma4 glm-dsa glm-loop glm4 glm4moe glm5-next
    gpt-oss gpt2 gptj gptneox granite granite_swa granitehybrid granitemoe graniteswitch grok grovemoe
    hrm_text hunyuan-dense hunyuan-moe hunyuan_vl hy_v3 hy_v4 hy_v4_flash inkling2
    inkling2_loop internlm2 jais jais2 jamba k2-horizon kimi-k3 kimi-k31 kimi-linear kolibri1 laguna
    lfm2 lfm2moe lfm3 limite llama llama4 maincoder maion-coder mamba mamba2 maple mellum metis16
    mimo2 minicpm minicpm3 minicpm5_moe minimax-01 minimax-m2 minimax-m3 mistral-large4 mistral3
    mistral4 mpt muse-glimmer muse-spark nanbeige nemochonk nemotron nemotron_h nemotron_h_moe olmo
    olmo2 olmoe openelm orion phi2 phi3 phimoe plamo plamo2 plamo3 plm quark qwen qwen2 qwen2moe
    qwen2vl qwen3 qwen35 qwen35moe qwen3moe qwen3next qwen3vl qwen3vlmoe qwen4exp raon1 refact
    ricursive rwkv6 rwkv6qwen2 rwkv7 seed_oss sensenova_u1 smallthinker smollm3 spark2_5 stablelm
    starcoder starcoder2 step35 talkie vllm-decision2 xing4_0 xverse zaya1
";
pub const UNKNOWN_KIND: &str =
    "This kind of model is too new for OpenDeploy. A later version may run it.";

pub fn runs(kind: &str) -> bool {
    KINDS.split_whitespace().any(|known| known == kind)
}

pub static HTTP: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("OpenDeploy")
        .build()
        .expect("the HTTP client can be built")
});

type Found = HashMap<(String, bool, u64), (Instant, Vec<Model>)>;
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

pub fn hex(text: &str, length: usize) -> Option<String> {
    (text.len() == length && text.bytes().all(|b| b.is_ascii_hexdigit())).then(|| text.into())
}

/// MB for the file, a context of 8192 tokens, and what the program itself needs.
pub fn memory(bytes: u64) -> u64 {
    bytes / 1_048_576 * 5 / 4 + 500
}

/// The id of the one model that a pasted address or command means.
pub fn named(text: &str, from_ollama: bool) -> Option<String> {
    let text = text.trim().split(['?', '#']).next()?;
    let text = text.strip_prefix("https://").unwrap_or(text);
    for start in ["ollama.com/library/", "ollama run ", "ollama pull "] {
        if let Some(name) = text.strip_prefix(start) {
            return Some(format!("{}{}", super::ollama::PREFIX, name.trim()));
        }
    }
    if from_ollama && text.contains(':') && !text.contains(['/', ' ']) {
        return Some(format!("{}{text}", super::ollama::PREFIX));
    }
    let text = ["huggingface.co/", "hf.co/"]
        .iter()
        .find_map(|start| text.strip_prefix(start))
        .unwrap_or(text);
    let mut parts = text.split('/');
    let id = format!("{}/{}", parts.next()?, parts.next()?);
    is_repository(&id).then_some(id)
}

/// Sizes a model is offered in, the best balance of size and quality first.
const SIZES: [&str; 7] = [
    "q4_k_m", "q4_k_s", "iq4_xs", "q4_0", "q5_k_m", "q6_k", "q8_0",
];

fn best_file(files: &[Value]) -> Option<&Value> {
    let name = |file: &Value| file["rfilename"].as_str().unwrap_or("").to_lowercase();
    let usable = |name: &str| {
        // Files in parts, and the parts that only see pictures or guess ahead, do not run alone.
        !["mmproj", "-of-", "mtp", "draft", "dfl", "imatrix", ".."]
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
        && entry["gguf"]["architecture"].as_str().is_some_and(runs)
        && entry["siblings"]
            .as_array()
            .is_some_and(|files| best_file(files).is_some())
}

fn read(entry: &Value) -> Option<Model> {
    let id = entry["id"].as_str().filter(|id| is_repository(id))?;
    if !can_chat(entry) {
        return None;
    }
    let file = best_file(entry["siblings"].as_array()?)?;
    let (path, commit) = (
        file["rfilename"].as_str()?,
        hex(entry["sha"].as_str()?, 40)?,
    );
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
        sha256: Cow::Owned(hex(file["lfs"]["sha256"].as_str()?, 64)?),
        memory: memory(bytes),
        license: entry["cardData"]["license"]
            .as_str()
            .map(|l| l.chars().take(40).collect()),
        downloads: entry["downloads"].as_u64(),
        published: entry["createdAt"]
            .as_str()
            .and_then(|at| at.get(..10))
            .map(str::to_string),
        page: Some(format!("{HUB}/{id}")),
    })
}

pub async fn find(id: &str) -> AppResult<Model> {
    if !is_repository(id) {
        return bad("Choose one of the models.");
    }
    let entry = get(&format!("/{id}"), &[("blobs", "true")]).await?;
    if entry["gguf"]["architecture"]
        .as_str()
        .is_some_and(|kind| !runs(kind))
    {
        return bad(UNKNOWN_KIND);
    }
    read(&entry).ok_or_else(|| {
        AppError::BadRequest(
            "This model cannot be installed. It needs a free GGUF file in one piece that can chat."
                .into(),
        )
    })
}

/// Models whose makers took out what keeps them from harmful answers. They only appear when someone
/// searches for them.
fn is_unfiltered(entry: &Value) -> bool {
    let file = entry["siblings"]
        .as_array()
        .and_then(|files| best_file(files));
    let tags = entry["tags"].as_array().into_iter().flatten();
    let said: Vec<String> = [&entry["id"], file.map_or(&Value::Null, |f| &f["rfilename"])]
        .into_iter()
        .chain(tags)
        .filter_map(|text| Some(text.as_str()?.to_lowercase()))
        .collect();
    [
        "uncensored",
        "abliterat",
        "heretic",
        "nsfw",
        "not-for-all-audiences",
    ]
    .iter()
    .any(|word| said.iter().any(|text| text.contains(word)))
}

/// Chat models for a server with this many MB of memory: the most used ones, or the newest of those
/// that people talk about. Really the newest are mostly tests that nobody has tried.
pub async fn search(text: &str, newest: bool, memory: u64) -> AppResult<Vec<Model>> {
    let text: String = text.trim().chars().take(80).collect();
    // A parameter takes about 0.6 bytes in the preferred size. The exact file is checked later.
    let billions = (memory.saturating_sub(500) * 4 / 5 * 10 / 6)
        .div_ceil(1000)
        .max(1);
    let key = (text.to_lowercase(), newest, billions);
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
                ("sort", if newest { "trendingScore" } else { "downloads" }),
                ("limit", "60"),
                ("num_parameters", most.as_str()),
            ];
            for field in [
                "gguf",
                "siblings",
                "gated",
                "downloads",
                "createdAt",
                "tags",
            ] {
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
        .filter(|entry| can_chat(entry) && (!text.is_empty() || !is_unfiltered(entry)))
        .collect();
    let created = |entry: &Value| entry["createdAt"].as_str().unwrap_or("").to_string();
    let downloads = |entry: &Value| entry["downloads"].as_u64().unwrap_or(0);
    match newest {
        true => entries.sort_by_key(|entry| std::cmp::Reverse(created(entry))),
        false => entries.sort_by_key(|entry| std::cmp::Reverse(downloads(entry))),
    }
    let mut looks = JoinSet::new();
    for entry in entries.iter().take(MAX_LOOKS) {
        if let Some(id) = entry["id"].as_str().map(str::to_string) {
            looks.spawn(async move { find(&id).await });
        }
    }
    let mut models: Vec<Model> = looks.join_all().await.into_iter().flatten().collect();
    match newest {
        true => models.sort_by(|a, b| b.published.cmp(&a.published)),
        false => models.sort_by_key(|model| std::cmp::Reverse(model.downloads)),
    }
    let mut found = FOUND.lock().unwrap();
    found.retain(|_, (at, _)| at.elapsed() < KEEP);
    found.insert(key, (Instant::now(), models.clone()));
    Ok(models)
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
            "createdAt": "2026-03-02T10:00:00.000Z",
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
            "dfly-Qwen3.5-Q4_K_M.gguf",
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
        assert_eq!(model.published.as_deref(), Some("2026-03-02"));
        assert!(read(&entry(&["Qwen3.5-0.8B-BF16.gguf"])).is_none());
    }

    #[test]
    fn a_harmless_name_does_not_hide_what_is_inside() {
        assert!(!is_unfiltered(&entry(&["a-Q4_K_M.gguf"])));
        assert!(is_unfiltered(&entry(&["a-UNCENSORED.Q4_K_M.gguf"])));
        let mut tagged = entry(&["a-Q4_K_M.gguf"]);
        tagged["tags"] = json!(["gguf", "base_model:b/c-Heretic"]);
        assert!(is_unfiltered(&tagged));
    }

    #[test]
    fn every_kind_is_one_word() {
        assert!(runs("gpt-oss") && runs("command-r"));
        assert!(!KINDS.split_whitespace().any(|kind| kind.ends_with('-')));
    }

    #[test]
    fn a_pasted_address_means_one_model() {
        for (text, id) in [
            (
                "https://huggingface.co/Qwen/Qwen3-4B-GGUF?library=llama.cpp",
                Some("Qwen/Qwen3-4B-GGUF"),
            ),
            (
                "hf.co/Qwen/Qwen3-4B-GGUF/tree/main",
                Some("Qwen/Qwen3-4B-GGUF"),
            ),
            (" Qwen/Qwen3-4B-GGUF ", Some("Qwen/Qwen3-4B-GGUF")),
            (
                "https://ollama.com/library/qwen3:4b",
                Some("ollama:qwen3:4b"),
            ),
            ("ollama run gemma3", Some("ollama:gemma3")),
            ("qwen", None),
            ("small qwen", None),
            ("a/b c", None),
        ] {
            assert_eq!(named(text, false).as_deref(), id, "{text}");
            assert_eq!(named(text, true).as_deref(), id, "{text}");
        }
        let tagged = |text| named(text, true);
        assert_eq!(tagged("qwen3:4b").as_deref(), Some("ollama:qwen3:4b"));
        assert_eq!(tagged("ollama run qwen3:4b"), tagged("qwen3:4b"));
        assert_eq!(tagged("small: qwen"), None);
        assert_eq!(named("qwen3:4b", false), None);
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
            (
                "gguf",
                json!({"architecture": "dory2", "chat_template": "x"}),
            ),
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
