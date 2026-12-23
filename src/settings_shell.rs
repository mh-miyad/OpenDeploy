use axum::extract::State;
use maud::{Html, html};

use crate::access::Actor;
use crate::error::AppResult;
use crate::{App, ui};

struct Entry {
    url: &'static str,
    icon: &'static str,
    label: &'static str,
    shown: bool,
}

pub async fn page(State(_app): State<App>, actor: Actor) -> AppResult<Html> {
    let admin = actor.is_admin();
    let here = actor.local && admin;
    let servers = actor.may("docker") || actor.may("traefik_files");
    let mut groups: Vec<(&str, Vec<Entry>)> = vec![
        (
            "Account",
            vec![
                Entry {
                    url: "/account",
                    icon: "user",
                    label: "Profile",
                    shown: true,
                },
                Entry {
                    url: "/account/sessions",
                    icon: "smartphone",
                    label: "Sessions",
                    shown: true,
                },
            ],
        ),
        (
            "Organization",
            vec![
                Entry {
                    url: "/members",
                    icon: "users",
                    label: "Members",
                    shown: admin,
                },
                Entry {
                    url: "/tags",
                    icon: "tags",
                    label: "Tags",
                    shown: admin,
                },
                Entry {
                    url: "/organizations",
                    icon: "building-2",
                    label: "Organizations",
                    shown: true,
                },
            ],
        ),
        (
            "Integrations",
            vec![
                Entry {
                    url: "/git-accounts",
                    icon: "git-branch",
                    label: "Git providers",
                    shown: actor.may("git"),
                },
                Entry {
                    url: "/registries",
                    icon: "package",
                    label: "Registry",
                    shown: admin,
                },
                Entry {
                    url: "/dns",
                    icon: "globe",
                    label: "DNS Providers",
                    shown: admin,
                },
                Entry {
                    url: "/storage",
                    icon: "hard-drive",
                    label: "S3 Destinations",
                    shown: admin,
                },
                Entry {
                    url: "/notifications",
                    icon: "bell",
                    label: "Notifications",
                    shown: admin,
                },
                Entry {
                    url: "/ai",
                    icon: "bot",
                    label: "AI",
                    shown: admin,
                },
                Entry {
                    url: "/telemetry",
                    icon: "scroll-text",
                    label: "Logs & Metrics",
                    shown: admin,
                },
            ],
        ),
        (
            "Security",
            vec![
                Entry {
                    url: "/vaults",
                    icon: "vault",
                    label: "Secrets",
                    shown: admin,
                },
                Entry {
                    url: "/ssh-keys",
                    icon: "key-round",
                    label: "SSH Keys",
                    shown: actor.may("ssh_keys"),
                },
                Entry {
                    url: "/certificates",
                    icon: "shield-check",
                    label: "Certificates",
                    shown: admin,
                },
            ],
        ),
        (
            "Platform",
            vec![
                Entry {
                    url: "/servers/local/web",
                    icon: "activity",
                    label: "Web Server",
                    shown: here,
                },
                Entry {
                    url: "/servers",
                    icon: "server",
                    label: "Servers",
                    shown: servers,
                },
                Entry {
                    url: "/opendeploy-update",
                    icon: "download",
                    label: "Updates",
                    shown: here,
                },
            ],
        ),
    ];
    if !matches!(actor.role.as_str(), "member" | "owner" | "admin") {
        for (_, group) in &mut groups {
            group.retain(|e| e.url.starts_with("/account") || e.url == "/organizations");
        }
    }
    for (_, group) in &mut groups {
        group.retain(|e| e.shown);
    }
    groups.retain(|(_, entries)| !entries.is_empty());
    Ok(ui::page(
        &actor,
        "Settings",
        html! {
            div.settings-shell {
                nav.settings-nav aria-label="Settings" {
                    input type="search" data-settings-search aria-label="Filter settings" placeholder="Filter settings…";
                    @for (name, entries) in &groups {
                        p.app-label { (name) }
                        @for e in entries {
                            a href=(e.url) { (ui::icon(e.icon)) (e.label) }
                        }
                    }
                }
                div.settings-main {
                    p.muted { "Account, organization and platform settings." }
                    @for (name, entries) in &groups {
                        h2 { (name) }
                        ul {
                            @for e in entries {
                                li { a href=(e.url) { (e.label) } }
                            }
                        }
                    }
                }
            }
        },
    ))
}
