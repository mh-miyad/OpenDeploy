//! The language models on offer, and the Compose service that downloads and runs one of them.

use std::borrow::Cow;

use serde_json::{Value, json};

use super::hub;
use crate::error::AppResult;
use crate::exec::Target;
use crate::util::quote;

/// What a visitor's question, the knowledge and the last messages have to fit into.
const CONTEXT: u32 = 8192;

#[derive(Clone, Copy, PartialEq)]
pub enum Engine {
    /// Has its own kernels for ternary weights, which make it several times as fast, but only on x86.
    Openset,
    LlamaCpp,
}

#[derive(Clone)]
pub struct Model {
    pub id: Cow<'static, str>,
    pub name: Cow<'static, str>,
    pub about: Cow<'static, str>,
    pub engine: Engine,
    pub url: Cow<'static, str>,
    pub bytes: u64,
    pub sha256: Cow<'static, str>,
    /// MB of memory that should be free for it.
    pub memory: u64,
    pub license: Option<String>,
    /// Only known for models that were looked up.
    pub downloads: Option<u64>,
}

pub const CATALOG: &[Model] = &[
    Model {
        id: Cow::Borrowed("gemma-4-e2b"),
        name: Cow::Borrowed("Gemma 4 E2B"),
        about: Cow::Borrowed(
            "Answers well in Bangla and English. The best choice for a website agent.",
        ),
        engine: Engine::LlamaCpp,
        url: Cow::Borrowed(
            "https://huggingface.co/unsloth/gemma-4-E2B-it-GGUF/resolve/0314792d7f1f7e229411f620751375812bb9faf2/gemma-4-E2B-it-Q4_K_M.gguf",
        ),
        bytes: 3_106_738_272,
        sha256: Cow::Borrowed("740185b21d22ceb83a11c3aa62ad5842ef32c70f6096d756bbee85a1e4ec34b8"),
        memory: 4200,
        license: None,
        downloads: None,
    },
    Model {
        id: Cow::Borrowed("bonsai-2-2b"),
        name: Cow::Borrowed("Bonsai 2 2B"),
        about: Cow::Borrowed(
            "Very fast and small, for English only. Needs an x86 server with AVX2, which nearly all rented servers have.",
        ),
        engine: Engine::Openset,
        url: Cow::Borrowed(
            "https://huggingface.co/prism-ml/Ternary-Bonsai-2-2B-gguf/resolve/a6032a5089ac27e96be3a80c7b42d1ad0bd89887/Ternary-Bonsai-2-2B-PTQ1_0.gguf",
        ),
        bytes: 429_183_456,
        sha256: Cow::Borrowed("36061ad406df8a4903a6db005be350c50fabfaf717f9ef0acf4b76adcd9929fa"),
        memory: 1200,
        license: None,
        downloads: None,
    },
    Model {
        id: Cow::Borrowed("qwen-3.5-0.8b"),
        name: Cow::Borrowed("Qwen 3.5 0.8B"),
        about: Cow::Borrowed(
            "Short, simple answers in English. Runs on small servers, also on ARM.",
        ),
        engine: Engine::LlamaCpp,
        url: Cow::Borrowed(
            "https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf",
        ),
        bytes: 532_517_120,
        sha256: Cow::Borrowed("bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517"),
        memory: 1200,
        license: None,
        downloads: None,
    },
];

pub async fn find(id: &str) -> AppResult<Model> {
    match CATALOG.iter().find(|m| m.id == id) {
        Some(model) => Ok(model.clone()),
        None => hub::find(id).await,
    }
}

/// MB that reading answers aloud adds: two voices in memory, and a Python image on the disk.
pub const VOICE_MEMORY: u64 = 600;
pub const VOICE_DISK: u64 = 1300;

/// Both programs take the key of their API from this variable.
pub const KEY: &str = "LLAMA_API_KEY";
pub const PORT: i32 = 8080;
const PARTIAL: &str = "/data/models/download";

impl Model {
    pub fn json(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "about": self.about, "bytes": self.bytes,
            "license": self.license, "downloads": self.downloads, "page": self.page(),
        })
    }

    /// MB on the disk, with the program that runs it.
    pub fn disk(&self) -> u64 {
        self.bytes / 1_000_000
            + match self.engine {
                Engine::Openset => 600,
                Engine::LlamaCpp => 1300,
            }
    }

    fn start(&self) -> String {
        let (folder, run) = match self.engine {
            // Its start script picks the kernels for the processor, and looks for models in its own folder.
            Engine::Openset => (
                "/data/models/2b",
                format!(
                    "touch /data/models/2b/no-mtp\nln -sfn /data/models /opt/openset-llm/models\n\
                     exec /opt/openset-llm/app/serve --model 2b --host 0.0.0.0 --port 8080 --ctx {CONTEXT} --no-webui"
                ),
            ),
            // Without a limit it keeps up to 8 GB of old prompts in memory.
            Engine::LlamaCpp => (
                "/data/models",
                format!(
                    "exec /app/llama-server -m /data/models/model.gguf --host 0.0.0.0 --port 8080 -c {CONTEXT} \
                     --parallel 1 --cache-ram 0 --reasoning off --no-ui"
                ),
            ),
        };
        let (url, bytes, sha) = (&self.url, self.bytes, &self.sha256);
        format!(
            "set -e
mkdir -p {folder}
if [ ! -f {folder}/model.gguf ]; then
  size=$(stat -c %s {PARTIAL} 2>/dev/null || echo 0)
  if [ \"$size\" -lt {bytes} ]; then
    echo 'Downloading the model.'
    curl -fsSL --retry 5 --retry-delay 5 -C - -o {PARTIAL} {url}
  fi
  echo '{sha}  {PARTIAL}' | sha256sum -c - || {{ rm -f {PARTIAL}; exit 1; }}
  mv {PARTIAL} {folder}/model.gguf
fi
{run}"
        )
    }
}

const VOICES: &str =
    "https://huggingface.co/rhasspy/piper-voices/resolve/8d2c956a41f53fda9e69322732b123196795ab29";
pub const BANGLA: &str = "bn_BD-google-medium";
pub const ENGLISH: &str = "en_US-ljspeech-medium";

fn voice_image() -> String {
    let files = [
        (
            "bn/bn_BD/google/medium/bn_BD-google-medium.onnx",
            "825dd8c2315957e0287a14b9744eca1852a688bc369ae33cf8d005b28d9e4ab1",
        ),
        (
            "bn/bn_BD/google/medium/bn_BD-google-medium.onnx.json",
            "d33f871f293f8351498884ee61b23eba39daf92e760e997d7532d819258788fb",
        ),
        (
            "en/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx",
            "6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22",
        ),
        (
            "en/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx.json",
            "141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860",
        ),
    ];
    let mut image = String::from(
        "FROM python:3.13-slim\nRUN pip install --no-cache-dir \"piper-tts[http]==1.9.3\" && mkdir /voices\n",
    );
    // ADD gives a folder that it has to create the mode of the files, and then nobody can enter it.
    for (path, sha) in files {
        image += &format!("ADD --checksum=sha256:{sha} --chmod=644 {VOICES}/{path} /voices/\n");
    }
    image
}

pub fn compose_file(model: &Model, voice: bool) -> String {
    let image = match model.engine {
        Engine::Openset => {
            "ghcr.io/opensetlabs/openset-llm:v0.3.8@sha256:be10f3ec9ab3783ba4d2bf09a503dfa3b0cff8dc89e085e91ee465b1082f60c3"
        }
        Engine::LlamaCpp => {
            "ghcr.io/ggml-org/llama.cpp:server-b13880@sha256:32ba20005892c83df1b9f609a27b5ccf58aa45e2f7539694a95c7dc971548461"
        }
    };
    let mut file = json!({
        "services": {
            "llm": {
                "image": image,
                // Compose would otherwise replace the variables of the script.
                "entrypoint": ["sh", "-c", model.start().replace('$', "$$")],
                "environment": {KEY: format!("${{{KEY}}}")},
                "restart": "unless-stopped",
                "volumes": ["models:/data/models"],
                "mem_limit": format!("{}m", model.memory * 5 / 4),
                "cap_drop": ["ALL"],
                "security_opt": ["no-new-privileges:true"],
                "healthcheck": {
                    "test": ["CMD", "curl", "-fsS", "http://127.0.0.1:8080/health"],
                    "interval": "15s",
                    "timeout": "5s",
                    // The first start downloads the model.
                    "start_period": "2h",
                },
            },
        },
        "volumes": {"models": {}},
    });
    if voice {
        file["services"]["voice"] = json!({
            "build": {"dockerfile_inline": voice_image()},
            "command": ["python3", "-m", "piper.http_server", "--host", "0.0.0.0", "--port", "5000",
                "-m", ENGLISH, "--data-dir", "/voices"],
            "restart": "unless-stopped",
            "mem_limit": "768m",
            "cap_drop": ["ALL"],
            "security_opt": ["no-new-privileges:true"],
        });
    }
    serde_yaml_ng::to_string(&file).expect("plain values always become YAML")
}

fn container(app: &str, service: &str) -> String {
    format!(
        "{service}=$(docker ps -q --filter label={} --filter label=com.docker.compose.service={service} | head -n1)\n",
        quote(&format!("com.docker.compose.project={app}"))
    )
}

pub async fn state(target: &Target, app: &str, bytes: i64, voice: bool) -> AppResult<Value> {
    let script = format!(
        "{}[ -n \"$llm\" ] || {{ echo state=stopped; exit 0; }}
if docker exec \"$llm\" curl -fsS -m 3 http://127.0.0.1:8080/health >/dev/null 2>&1; then echo state=ready
elif [ \"$(docker inspect -f '{{{{.RestartCount}}}}' \"$llm\")\" -ge 3 ]; then echo state=failed
else echo state=loading; echo \"bytes=$(docker exec \"$llm\" stat -c %s {PARTIAL} 2>/dev/null || echo 0)\"; fi{}",
        container(app, "llm"),
        match voice {
            true => format!(
                "\n{}[ -z \"$voice\" ] || echo \"voice=$(docker inspect -f '{{{{if .State.Restarting}}}}{{{{.RestartCount}}}}{{{{end}}}}' \"$voice\")\"",
                container(app, "voice")
            ),
            false => String::new(),
        }
    );
    let text = target.root(&script).await?.ok()?;
    let value = |key: &str| text.lines().find_map(|l| l.strip_prefix(key)).unwrap_or("");
    Ok(json!({
        "state": value("state="),
        "downloaded": value("bytes=").trim().parse::<u64>().unwrap_or(0),
        "bytes": bytes,
        "voiceFailed": value("voice=").trim().parse::<u32>().unwrap_or(0) >= 3,
    }))
}

/// Posts what arrives on stdin to one of the two programs, which are not reachable from outside.
pub fn ask(app: &str, url: &str, seconds: u32) -> String {
    format!(
        "{}[ -n \"$llm\" ] || {{ echo 'The model does not run.' >&2; exit 1; }}
exec docker exec -i \"$llm\" sh -c 'exec curl -sSN --fail-with-body --max-time {seconds} \
-H \"Content-Type: application/json\" -H \"Authorization: Bearer ${KEY}\" --data-binary @- {url}'",
        container(app, "llm")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_service_checks_what_it_downloads() {
        for model in CATALOG {
            let file: Value = serde_yaml_ng::from_str(&compose_file(model, false)).unwrap();
            let script = file["services"]["llm"]["entrypoint"][2].as_str().unwrap();
            let script = script.replace("$$", "$");
            assert!(
                !file["services"]["llm"]["entrypoint"][2]
                    .as_str()
                    .unwrap()
                    .replace("$$", "")
                    .contains('$')
            );
            assert!(script.contains(&*model.sha256) && script.contains(&*model.url));
            assert!(file["services"].get("voice").is_none());
            assert!(file["services"]["llm"].get("ports").is_none());
            assert_eq!(
                file["services"]["llm"]["environment"][KEY],
                "${LLAMA_API_KEY}"
            );
            let ok = std::process::Command::new("sh")
                .args(["-n", "-c", &script])
                .status()
                .unwrap();
            assert!(ok.success(), "{}", model.id);
        }
        let file: Value = serde_yaml_ng::from_str(&compose_file(&CATALOG[0], true)).unwrap();
        let image = file["services"]["voice"]["build"]["dockerfile_inline"]
            .as_str()
            .unwrap();
        assert_eq!(image.matches("--checksum=sha256:").count(), 4);
        assert!(image.find("mkdir /voices").unwrap() < image.find("ADD ").unwrap());
        for voice in [BANGLA, ENGLISH] {
            assert!(image.contains(&format!("{voice}.onnx ")));
        }
    }

    #[test]
    fn names_cannot_leave_their_quotes() {
        let script = ask("x'; rm -rf /; '", "http://voice:5000/synthesize", 60);
        assert!(script.contains(r"'com.docker.compose.project=x'\''; rm -rf /; '\'''"));
    }
}
