//! What a server can carry, so that nobody installs a model that ends in a crash.

use serde_json::{Value, json};

use super::model::{Engine, Model, VOICE_DISK, VOICE_MEMORY};
use crate::error::AppResult;
use crate::exec::Target;

const PROBE: &str = r#"
echo "arch=$(uname -m)"
echo "cpu=$(awk -F ': ' '/^model name/ {print $2; exit}' /proc/cpuinfo)"
echo "cores=$(nproc)"
if grep -qw avx2 /proc/cpuinfo; then echo avx2=yes; fi
awk '/^MemTotal/{print "total="$2}/^MemAvailable/{print "free="$2}' /proc/meminfo
if root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null); then echo docker=yes; fi
[ -d "$root" ] || root=/
df -Pk "$root" | awk 'NR==2{print "disk="$4}'
"#;

/// MB of memory up to which a model answers quickly enough without a graphics card.
pub const QUICK: u64 = 7500;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Level {
    Good,
    Slow,
    Tight,
    No,
}

impl Level {
    pub fn name(self) -> &'static str {
        match self {
            Self::Good => "good",
            Self::Slow => "slow",
            Self::Tight => "tight",
            Self::No => "no",
        }
    }
}

/// Sizes are in MB.
#[derive(Default)]
pub struct Facts {
    arch: String,
    cpu: String,
    cores: u64,
    avx2: bool,
    pub total: u64,
    free: u64,
    disk: u64,
    docker: bool,
}

pub async fn look(target: &Target) -> AppResult<Facts> {
    Ok(Facts::parse(&target.root(PROBE).await?.ok()?))
}

fn gb(mb: u64) -> String {
    format!("{:.1} GB", mb as f64 / 1024.0)
}

impl Facts {
    fn parse(text: &str) -> Self {
        let mut facts = Self::default();
        for (key, value) in text.lines().filter_map(|l| l.split_once('=')) {
            let value = value.trim();
            let mb = || value.parse::<u64>().unwrap_or(0) / 1024;
            match key {
                "arch" => facts.arch = value.into(),
                "cpu" => facts.cpu = value.into(),
                "cores" => facts.cores = value.parse().unwrap_or(0),
                "avx2" => facts.avx2 = true,
                "total" => facts.total = mb(),
                "free" => facts.free = mb(),
                "disk" => facts.disk = mb(),
                "docker" => facts.docker = true,
                _ => {}
            }
        }
        facts
    }

    pub fn json(&self) -> Value {
        json!({
            "cpu": if self.cpu.is_empty() { &self.arch } else { &self.cpu },
            "cores": self.cores,
            "memory": self.total,
            "memoryFree": self.free,
            "diskFree": self.disk,
        })
    }

    pub fn fit(&self, model: &Model, voice: bool) -> (Level, String) {
        let (mut memory, mut disk) = (model.memory, model.disk());
        if voice {
            memory += VOICE_MEMORY;
            disk += VOICE_DISK;
        }
        if !self.docker {
            return (Level::No, "Docker does not run on this server yet.".into());
        }
        if !matches!(self.arch.as_str(), "x86_64" | "aarch64") {
            return (
                Level::No,
                format!("There is no build for this processor ({}).", self.arch),
            );
        }
        if model.engine == Engine::Openset && !self.avx2 {
            return (
                Level::No,
                "Needs an x86 processor with AVX2, which this server does not have.".into(),
            );
        }
        if self.total < memory {
            return (
                Level::No,
                format!(
                    "Needs {} of memory. This server has {}.",
                    gb(memory),
                    gb(self.total)
                ),
            );
        }
        if self.disk < disk {
            return (
                Level::No,
                format!(
                    "Needs {} of disk space. {} is free.",
                    gb(disk),
                    gb(self.disk)
                ),
            );
        }
        if self.free < memory {
            return (
                Level::Tight,
                format!(
                    "Needs {} of memory, and only {} is free. Other services may become slow or stop.",
                    gb(memory),
                    gb(self.free)
                ),
            );
        }
        if self.cores < 2 || self.arch == "x86_64" && !self.avx2 {
            return (
                Level::Slow,
                "It fits, but answers will be slow on this processor.".into(),
            );
        }
        if model.memory > QUICK {
            return (
                Level::Slow,
                "It fits, but a model this big takes its time. A smaller one answers faster."
                    .into(),
            );
        }
        (Level::Good, "Runs well here.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::model::CATALOG;

    fn facts(memory_mb: u64, free_mb: u64) -> Facts {
        Facts::parse(&format!(
            "arch=x86_64\ncpu=AMD EPYC 7543P 32-Core\ncores=2\navx2=yes\ntotal={}\nfree={}\ndocker=yes\ndisk={}\n",
            memory_mb * 1024,
            free_mb * 1024,
            40_000 * 1024
        ))
    }

    #[test]
    fn a_model_is_only_offered_where_it_fits() {
        let (fast, simple) = (&CATALOG[1], &CATALOG[2]);
        let level = |f: &Facts, m, voice| f.fit(m, voice).0;
        assert_eq!(level(&facts(8000, 6000), fast, true), Level::Good);
        assert_eq!(level(&facts(8000, fast.memory), fast, false), Level::Good);
        assert_eq!(level(&facts(8000, fast.memory), fast, true), Level::Tight);
        assert_eq!(level(&facts(fast.memory - 1, 500), fast, false), Level::No);

        let big = Model {
            memory: QUICK + 1,
            ..simple.clone()
        };
        assert_eq!(level(&facts(16_000, 12_000), &big, false), Level::Slow);
        assert_eq!(level(&facts(16_000, 2_000), &big, false), Level::Tight);

        let mut small_disk = facts(8000, 6000);
        small_disk.disk = fast.disk();
        assert_eq!(level(&small_disk, fast, false), Level::Good);
        assert_eq!(level(&small_disk, fast, true), Level::No);

        let mut old = facts(8000, 6000);
        old.avx2 = false;
        assert_eq!(level(&old, fast, false), Level::No);
        assert_eq!(level(&old, simple, false), Level::Slow);
        old.arch = "aarch64".into();
        assert_eq!(level(&old, fast, false), Level::No);
        assert_eq!(level(&old, simple, false), Level::Good);
        old.arch = "riscv64".into();
        assert_eq!(level(&old, simple, false), Level::No);
        assert_eq!(level(&Facts::default(), simple, false), Level::No);
    }

    #[test]
    fn the_probe_is_valid_shell() {
        let ok = std::process::Command::new("sh")
            .args(["-n", "-c", PROBE])
            .status()
            .unwrap();
        assert!(ok.success());
    }
}
