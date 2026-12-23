use axum::http::StatusCode;
use maud::{DOCTYPE, Html, html};

use crate::access::Actor;
use crate::servers::ServerView;

fn shell(title: &str, body: Html) -> Html {
    html! {
        (DOCTYPE)
        html lang="en" {
            head {
                meta charset="utf-8";
                meta name="viewport" content="width=device-width, initial-scale=1";
                title { (title) " · OpenDeploy" }
                link rel="icon" href="/opendeploy.svg";
                link rel="stylesheet" href=(format!("/style.css?v={}", env!("CARGO_PKG_VERSION")));
                script src=(format!("/theme.js?v={}", env!("CARGO_PKG_VERSION"))) {}
                script src=(format!("/app.js?v={}", env!("CARGO_PKG_VERSION"))) type="module" {}
            }
            body { (body) }
        }
    }
}

pub fn icon(name: &str) -> Html {
    html! { svg.i aria-hidden="true" { use href=(format!("/sprite.svg?v={}#{name}", env!("CARGO_PKG_VERSION"))) {} } }
}

pub fn bare_page(title: &str, body: Html) -> Html {
    shell(
        title,
        html! {
            div.entry {
                aside {
                    a.brand href="/" { span.logo {} span { "OpenDeploy" } }
                    p { "Applications, databases and servers in one workspace." }
                }
                main { h1 { (title) } (body) }
            }
        },
    )
}

pub fn error_page(status: StatusCode, message: &str) -> Html {
    let title = status.canonical_reason().unwrap_or("Error");
    bare_page(
        title,
        html! {
            p.error.pre role="alert" { (message) }
            div.actions {
                button type="button" data-back hidden { "Go back" }
                a.button.quiet href="/" { "Go to the start page" }
            }
        },
    )
}

struct Entry {
    url: &'static str,
    icon: &'static str,
    label: &'static str,
    about: &'static str,
    shown: bool,
}

fn entries(actor: &Actor) -> [(&'static str, Vec<Entry>); 2] {
    let admin = actor.is_admin();
    let here = actor.local && admin;
    let docker = actor.local && actor.may("docker");
    let traefik = actor.local && actor.may("traefik_files");
    let servers = actor.may("docker") || actor.may("traefik_files");
    let entry = |(url, icon, label, about, shown)| Entry {
        url,
        icon,
        label,
        about,
        shown,
    };
    let home = [
        ("/home", "house", "Home", "", true),
        (
            "/projects",
            "folder",
            "Projects",
            "Create and manage your projects",
            true,
        ),
        (
            "/overview",
            "layout-grid",
            "Overview",
            "Every service, backup and domain in one list",
            true,
        ),
        (
            "/deploy",
            "plus",
            "Deploy",
            "Paste a Git address, and everything else is set up",
            actor.may("create_services"),
        ),
        (
            "/applications",
            "box",
            "Applications",
            "Deploy from Git, a Docker image or a zip file",
            true,
        ),
        (
            "/compose",
            "layers",
            "Compose",
            "Run several containers as one service",
            true,
        ),
        (
            "/databases",
            "database",
            "Databases",
            "PostgreSQL, MySQL, MariaDB, MongoDB, Redis and libSQL",
            true,
        ),
        (
            "/servers/local/monitoring",
            "chart-bar-big",
            "Monitoring",
            "",
            here,
        ),
        (
            "/schedules",
            "clock",
            "Schedules",
            "Run commands at set times",
            true,
        ),
        (
            "/backups",
            "archive",
            "Backups",
            "Save databases and volumes at set times",
            true,
        ),
        (
            "/servers/local/web/files",
            "gallery-vertical-end",
            "Traefik File System",
            "",
            traefik,
        ),
        ("/servers/local/docker", "blocks", "Docker", "", docker),
        (
            "/servers/local/web/requests",
            "forward",
            "Requests",
            "",
            here,
        ),
        (
            "/jobs",
            "rocket",
            "Deployments",
            "Everything OpenDeploy has run, with its log",
            true,
        ),
    ];
    let settings = [
        ("/servers/local/web", "activity", "Web Server", "", here),
        (
            "/account",
            "user",
            "Profile",
            "Your sign-in, passkeys and API keys",
            true,
        ),
        (
            "/account/sessions",
            "smartphone",
            "Sessions",
            "Where your account is signed in",
            true,
        ),
        (
            "/servers",
            "server",
            "Remote Servers",
            "Manage every VPS of this organization over SSH",
            servers,
        ),
        (
            "/members",
            "users",
            "Users",
            "Invite people and choose what they may do",
            admin,
        ),
        (
            "/organizations",
            "building-2",
            "Organizations",
            "Keep servers and projects apart",
            true,
        ),
        (
            "/ssh-keys",
            "key-round",
            "SSH Keys",
            "Used for servers and private repositories",
            actor.may("ssh_keys"),
        ),
        (
            "/ai",
            "bot",
            "AI",
            "Assistants that explain logs and suggest services",
            admin,
        ),
        ("/tags", "tags", "Tags", "Group your projects", admin),
        (
            "/git-accounts",
            "git-branch",
            "Git providers",
            "Connect GitHub, GitLab, Gitea or Bitbucket",
            actor.may("git"),
        ),
        (
            "/registries",
            "package",
            "Registry",
            "Where images are pushed to and pulled from",
            admin,
        ),
        (
            "/telemetry",
            "scroll-text",
            "Logs & Metrics",
            "Send logs and metrics to other services",
            admin,
        ),
        (
            "/vaults",
            "vault",
            "Secrets",
            "Read variables from a secret manager",
            admin,
        ),
        (
            "/dns",
            "globe",
            "DNS Providers",
            "Change DNS records from here",
            admin,
        ),
        (
            "/storage",
            "hard-drive",
            "S3 Destinations",
            "Where backups are stored",
            admin,
        ),
        (
            "/certificates",
            "shield-check",
            "Certificates",
            "Use your own certificates for domains",
            admin,
        ),
        (
            "/notifications",
            "bell",
            "Notifications",
            "Get told about deployments, backups and problems",
            admin,
        ),
        ("/opendeploy-update", "download", "Updates", "", here),
        ("/settings", "settings", "Settings", "", true),
    ];
    let mut groups: [(&'static str, Vec<Entry>); 2] = [("Home", vec![]), ("Settings", vec![])];
    let extra = [
        (
            "/templates",
            "layout-grid",
            "Templates",
            "",
            actor.may("create_services"),
        ),
        ("/servers/local/networks", "boxes", "Networks", "", here),
        (
            "/servers/local/terminal",
            "scroll-text",
            "Terminal",
            "",
            here,
        ),
        ("/overview?view=domains", "globe", "Domains", "", true),
    ];
    for e in home
        .into_iter()
        .chain(settings)
        .chain(extra)
        .map(entry)
        .filter(|e| e.shown)
    {
        let group = match e.url {
            "/account" | "/account/sessions" | "/members" | "/organizations" | "/ssh-keys"
            | "/opendeploy-update" | "/backups" | "/schedules" | "/git-accounts"
            | "/registries" | "/dns" | "/storage" | "/certificates" | "/notifications"
            | "/vaults" | "/telemetry" | "/tags" | "/ai" | "/settings" | "/jobs" => 1,
            url if url.starts_with("/servers") => 1,
            _ => 0,
        };
        if e.url == "/servers" {
            groups[group].1.insert(0, e)
        } else {
            groups[group].1.push(e)
        }
    }
    if !matches!(actor.role.as_str(), "member" | "owner" | "admin") {
        for (_, group) in &mut groups {
            group.retain(|e| e.url.starts_with("/account") || e.url == "/organizations");
        }
    }
    groups
}

fn shortcuts(actor: &Actor) -> Html {
    html! {
        @if actor.may("create_projects") {
            a href="/projects#new" { (icon("folder")) "Create project" }
        }
        @if actor.may("create_services") {
            a href="/deploy" { (icon("git-branch")) "Deploy repository" }
            a href="/applications#new" { (icon("box")) "Create application" }
            a href="/databases#new" { (icon("database")) "Create database" }
            a href="/compose#new" { (icon("layers")) "Create Compose service" }
            a href="/templates" { (icon("layout-grid")) "Use a template" }
        }
        @if actor.is_admin() {
            a href="/servers#new" { (icon("server")) "Connect server" }
        }
    }
}

pub fn empty(icon_name: &str, title: &str, hint: &str) -> Html {
    html! { div.empty { (icon(icon_name)) h2 { (title) } p.muted { (hint) } } }
}

/// The address of the entry that is the longest beginning of `path`.
fn current<'a>(urls: impl Iterator<Item = &'a str>, path: &str) -> &'a str {
    let path = match path.split('/').nth(1).unwrap_or("") {
        "templates" => "/templates",
        "volume-backups" | "opendeploy-backup" => "/backups",
        _ => path,
    };
    let inside = |url: &&str| {
        path.strip_prefix(url)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    };
    urls.filter(inside)
        .max_by_key(|url| url.len())
        .unwrap_or("")
}

pub fn page(actor: &Actor, title: &str, body: Html) -> Html {
    let body = body.into_string();
    let (lead, sections) = split(&body);
    let service = service(&actor.path);
    let own = service.is_some_and(|(_, base)| base == actor.path);
    let (new, sections): (Vec<_>, Vec<_>) = sections.into_iter().partition(|(title, _)| {
        !own && (title.starts_with("New ")
            || title.starts_with("Add ")
            || *title == "Quick Connect"
            || *title == "Create Project")
    });
    // An empty list leaves nothing to do but to create the first entry.
    let empty = lead.trim().is_empty() && sections.is_empty();
    // The first paragraph of a service says where it is and how it is doing.
    let (place, lead) = match lead.split_once("</p>") {
        Some((place, lead)) if own => (place, lead),
        _ => ("", lead),
    };
    let groups = entries(actor);
    let all = || groups.iter().flat_map(|g| &g.1).filter(|e| e.shown);
    let here = current(all().map(|e| e.url), &actor.path);
    let entry = all().find(|e| e.url == here);
    shell(
        title,
        html! {
            a.skip href="#main" { "Skip to the content" }
            nav #menu popover aria-label="Main" data-scope=(format!("{}-{}", actor.id,actor.org_id)) {
                div.org-row {
                    span.org-logo aria-hidden="true" { span.logo {} }
                    form.organization method="post" action="/organizations/switch" {
                        select name="id" aria-label="Active organization" data-autosubmit {
                            @for (id, name) in &actor.orgs {
                                option value=(id) selected[*id == actor.org_id] { (name) }
                            }
                        }
                        noscript { button { "Switch" } }
                    }
                    a.quiet.round href="/notifications" aria-label="Notifications" { (icon("bell")) }
                }
                div.entries {
                    @for (name, entries) in &groups {
                        @if !entries.is_empty() {
                            details open {
                                summary { (name) }
                                @for e in entries {
                                    a href=(e.url) title=(e.label) aria-label=(e.label) aria-current=[(e.url == here).then_some("page")] { (icon(e.icon)) span { (e.label) } }
                                }
                            }
                        }
                    }
                }
                @if actor.local && actor.is_admin() {
                    a.button.quiet.update-btn href="/opendeploy-update" { (icon("download")) "Update Available" span class="dot done" aria-hidden="true" {} }
                }
                div.person {
                    a href="/account" title=(actor.email) {
                        span.avatar-sm aria-hidden="true" { (actor.email.chars().next().unwrap_or('?').to_ascii_uppercase()) }
                        span.person-stack { strong { "Account" } span { (actor.email) } }
                    }
                    form.inline method="post" action="/logout" { button.quiet.round title="Sign out" aria-label="Sign out" { (icon("log-out")) } }
                }
                p.version { "Version v" (env!("CARGO_PKG_VERSION")) }
            }
            div.inset {
                header.top {
                    button.quiet.round.menu type="button" popovertarget="menu" aria-label="Menu" { (icon("menu")) }
                    button.quiet.round.collapse type="button" data-collapse aria-label="Collapse sidebar" hidden { (icon("panel-left")) }
                    nav.crumbs aria-label="Breadcrumb" {
                        @if let Some(e) = entry { a.place href=(e.url) { (e.label) } }
                        @if entry.is_none_or(|e|e.url != actor.path) { span { "/" } strong.place { (title) } }
                    }
                    time.clock data-clock aria-hidden="true" { "Server Time: " span data-clock-time { "--:--:--" } " " span.muted { "UTC | UTC+00:00" } }
                    form.search method="get" action="/search" role="search" {
                        (icon("search"))
                        input type="search" name="q" placeholder="Search" aria-label="Search";
                    }
                    @if actor.may("create_projects") || actor.may("create_services") {
                        details.popup.quick {
                            summary.button aria-label="Quick create" { (icon("plus")) span { "Create" } }
                            div.flyout { (shortcuts(actor)) }
                        }
                    }
                    button.quiet.round type="button" data-theme-switch aria-label="Switch between light and dark" hidden { (icon("sun")) (icon("moon")) }
                    details.popup {
                        summary.avatar aria-label="User menu" { (actor.email.chars().next().unwrap_or('?').to_ascii_uppercase()) }
                        div.flyout {
                            strong { (actor.email) }
                            a href="/account" { (icon("user")) "Profile & security" }
                            a href="/account/sessions" { (icon("smartphone")) "Sessions" }
                            form.inline method="post" action="/logout" { button.quiet { (icon("log-out")) "Sign out" } }
                        }
                    }
                }
                main #main {
                    div.sheet {
                        div.head {
                            div {
                                h1 { (title) }
                                @if own { (raw(place)) (raw("</p>")) }
                                @else if let Some(e) = entry && e.url == actor.path && !e.about.is_empty() { p.muted { (e.about) } }
                            }
                            @if own { div.lead { (raw(lead)) } }
                            @for (title, body) in &new {
                                details.create open[empty] id=[(*title == new[0].0).then_some("new")] {
                                    summary.button { (icon("plus")) (raw(title)) }
                                    div.card { (raw(body)) }
                                }
                            }
                        }
                        div.content {
                            @if let Some((kind, base)) = service {
                                (service_tabs(kind, base, &actor.path, &sections))
                                @if own { (panels(kind, &sections)) } @else { div.lead { (raw(lead)) } (cards(&sections)) }
                            } @else {
                                div.lead { (raw(lead)) }
                                (cards(&sections))
                            }
                        }
                    }
                }
            }
        },
    )
}

fn raw(text: &str) -> Html {
    Html::from_already_escaped(text.into())
}

type Section<'a> = (&'a str, &'a str);

/// Cuts a page before each heading that is not inside another block: what comes before the first
/// one, then the title and the content of each section.
fn split(body: &str) -> (&str, Vec<Section<'_>>) {
    const BLOCKS: [&str; 9] = [
        "div", "form", "details", "section", "fieldset", "figure", "table", "ul", "nav",
    ];
    let (mut depth, mut at, mut starts) = (0, 0, Vec::new());
    while let Some(i) = body[at..].find('<').map(|i| i + at) {
        let tag = &body[i + 1..];
        let (closing, tag) = match tag.strip_prefix('/') {
            Some(tag) => (true, tag),
            None => (false, tag),
        };
        let name = &tag[..tag
            .find(|c: char| !c.is_ascii_alphanumeric())
            .unwrap_or(tag.len())];
        if BLOCKS.contains(&name) {
            depth += if closing { -1 } else { 1 };
        } else if depth == 0 && !closing && name == "h2" {
            starts.push(i);
        }
        at = i + 1;
    }
    let ends = starts.iter().skip(1).copied().chain([body.len()]);
    let sections = starts.iter().zip(ends).filter_map(|(&start, end)| {
        let (title, content) = body[start..end].split_once("</h2>")?;
        Some((title.split_once('>')?.1, content))
    });
    let lead = &body[..starts.first().copied().unwrap_or(body.len())];
    (lead, sections.collect())
}

fn cards(sections: &[Section]) -> Html {
    html! {
        @for (title, body) in sections {
            section.card.dangerous[title.starts_with("Delete") || *title == "Start again empty"] {
                h2 { (raw(title)) }
                (raw(body))
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Service {
    Application,
    Compose,
    Database,
}

/// The kind and the main address of the service that a page belongs to.
fn service(path: &str) -> Option<(Service, &str)> {
    let mut parts = path.split('/').skip(1);
    let (kind, depth) = match parts.next()? {
        "applications" => (Service::Application, 3),
        "compose" => (Service::Compose, 3),
        "databases" => (Service::Database, 4),
        _ => return None,
    };
    let end = path.match_indices('/').nth(depth - 1).map(|(i, _)| i);
    if path.split('/').count() < depth {
        return None;
    }
    Some((kind, &path[..end.unwrap_or(path.len())]))
}

/// Tabs with an address that begins with a slash are pages of their own.
fn tabs_of(kind: Service) -> &'static [(&'static str, &'static str)] {
    match kind {
        Service::Application => &[
            ("general", "General"),
            ("environment", "Environment"),
            ("/domains", "Domains"),
            ("deployments", "Deployments"),
            ("/previews", "Preview Deployments"),
            ("/logs", "Logs"),
            ("/patches", "Patches"),
            ("/monitoring", "Monitoring"),
            ("advanced", "Advanced"),
        ],
        Service::Compose => &[
            ("general", "General"),
            ("environment", "Environment"),
            ("domains", "Domains"),
            ("deployments", "Deployments"),
            ("/logs", "Logs"),
            ("/patches", "Patches"),
            ("/monitoring", "Monitoring"),
            ("advanced", "Advanced"),
        ],
        Service::Database => &[
            ("general", "General"),
            ("environment", "Environment"),
            ("/logs", "Logs"),
            ("/monitoring", "Monitoring"),
            ("advanced", "Advanced"),
        ],
    }
}

fn tab_of(title: &str) -> &'static str {
    match title {
        "Source" | "Provider" => "source",
        "Build" | "Build server and registry" => "build",
        "Connection" | "Service overview" | "Automatic deployment" | "Deploy Settings" => "general",
        "Storage" | "Files" | "Volumes" => "storage",
        "Outside access" | "Published ports" | "Networks" | "Network" | "Isolation and names" => {
            "networking"
        }
        "Deployments" => "deployments",
        "Environment variables" => "environment",
        "Domains" => "domains",
        _ => "advanced",
    }
}

fn is_advanced_tab(tab: &str) -> bool {
    matches!(
        tab,
        "source" | "build" | "storage" | "networking" | "advanced"
    )
}

fn service_tabs(kind: Service, base: &str, path: &str, sections: &[Section]) -> Html {
    let first = path == base;
    let first_operational = tabs_of(kind)
        .iter()
        .filter(|t| !t.0.starts_with('/') && !is_advanced_tab(t.0))
        .find(|t| sections.iter().any(|s| tab_of(s.0) == t.0))
        .map(|t| t.0);
    // Slash pages carry their own sections, not the main page's, so keep Advanced there like the other anchor tabs.
    let show_advanced = sections.iter().any(|s| is_advanced_tab(tab_of(s.0))) || !first;
    html! {
        nav.tabs aria-label="Service" {
            @for (tab, label) in tabs_of(kind).iter() {
                @if tab.starts_with('/') {
                    a href=(format!("{base}{tab}")) aria-current=[(path[base.len()..] == **tab).then_some("page")] { (label) }
                } @else if *tab == "advanced" {
                    @if show_advanced {
                        a href=(format!("{base}#advanced")) data-tab=[first.then_some(tab)] { (label) }
                    }
                } @else if !first || sections.iter().any(|s|tab_of(s.0) == *tab) {
                    a href=(format!("{base}#{tab}")) data-tab=[first.then_some(tab)] aria-current=[(first && first_operational == Some(*tab)).then_some("page")] { (label) }
                }
            }
        }
    }
}

fn panels(kind: Service, sections: &[Section]) -> Html {
    let operational: Vec<_> = tabs_of(kind)
        .iter()
        .filter(|t| !t.0.starts_with('/') && !is_advanced_tab(t.0))
        .filter(|t| sections.iter().any(|s| tab_of(s.0) == t.0))
        .collect();
    let advanced: Vec<&'static str> = ["source", "build", "storage", "networking", "advanced"]
        .into_iter()
        .filter(|tab| sections.iter().any(|s| tab_of(s.0) == *tab))
        .collect();
    html! {
        @for (i, (tab, _)) in operational.iter().copied().enumerate() {
            div.panel.on[i == 0] id=(format!("tab-{tab}")) {
                @let own: Vec<_> = sections.iter().copied().filter(|s| tab_of(s.0) == *tab).collect();
                (cards(&own))
            }
        }
        @if !advanced.is_empty() {
            div.panel.on[operational.is_empty()] id="tab-advanced" {
                @for tab in advanced.iter().copied() {
                    div id=(format!("settings-{tab}")) {
                        @let own: Vec<_> = sections.iter().copied().filter(|s| tab_of(s.0) == tab).collect();
                        (cards(&own))
                    }
                }
            }
        }
    }
}

pub fn server_page(actor: &Actor, server: &ServerView, tab: &str, body: Html) -> Html {
    let base = format!("/servers/{}", server.id);
    page(
        actor,
        &server.name,
        html! {
            p.muted { (server.address) }
            @if server.watched {
                p { span class="badge busy" { "Monitor only" } " OpenDeploy shows this server and changes nothing on it. " a href=(format!("{base}/settings")) { "Allow changes" } }
            }
            nav.tabs {
                @for (path, label) in [
                    ("", "Overview"), ("/monitoring", "Monitoring"), ("/packages", "Updates and packages"), ("/firewall", "Firewall"), ("/security", "Security"), ("/health", "Health"),
                    ("/services", "Services"), ("/docker", "Docker"), ("/networks", "Networks"), ("/nodes", "Swarm"), ("/web", "Web server"), ("/files", "Files"), ("/terminal", "Terminal"), ("/command", "Command"),
                ].into_iter().filter(|(path, _)| !server.watched || !matches!(*path, "/terminal" | "/command")).filter(|(_, label)| actor.is_admin() || (*label == "Docker" && actor.may("docker"))) {
                    a href=(format!("{base}{path}")) aria-current=[(tab == label).then_some("page")] { (label) }
                }
                @if !actor.is_admin() && actor.may("traefik_files") {
                    a href=(format!("{base}/web/files")) aria-current=[(tab == "Web server").then_some("page")] { "Web server" }
                }
                @if server.id != "local" && actor.is_admin() {
                    a href=(format!("{base}/settings")) aria-current=[(tab == "Settings").then_some("page")] { "Settings" }
                }
            }
            (body)
        },
    )
}

pub fn table(head: &[&str], rows: Html) -> Html {
    html! {
        div.scroll {
            table {
                thead { tr { @for h in head { th { (h) } } } }
                tbody { (rows) }
            }
        }
    }
}

/// The state of a container, where running is what it should do.
pub fn state(state: &str) -> Html {
    let class = match state {
        "running" => "good",
        "restarting" => "busy",
        "exited" | "dead" => "bad",
        _ => "plain",
    };
    html! { @if !state.is_empty() { span class=(format!("badge {class}")) { (state) } } }
}

pub fn badge(status: &str) -> Html {
    let class = match status {
        "done" | "active" => "good",
        "running" => "busy",
        "error" | "failed" | "interrupted" => "bad",
        _ => "plain",
    };
    let label = match status {
        "done" => "Done",
        "active" => "Active",
        "running" => "Building",
        "error" | "failed" => "Failed",
        "interrupted" => "Interrupted",
        "cancelled" => "Cancelled",
        _ => status,
    };
    html! { @if !status.is_empty() { span class=(format!("badge {class}")) { (label) } } }
}

/// A toggle row. A disabled switch is not submitted, so presence-based handlers read it as off.
pub fn switch_row(
    name: &str,
    value: &str,
    on: bool,
    label: &str,
    description: &str,
    disabled: bool,
) -> Html {
    html! {
        label.switch-row {
            span { strong { (label) } @if !description.is_empty() { small { (description) } } }
            input type="checkbox" role="switch" name=(name) value=(value) checked[on] disabled[disabled];
        }
    }
}

/// A one-button form. `confirm` asks before sending; `fields` become hidden inputs.
pub fn action(url: &str, label: &str, confirm: Option<&str>, fields: &[(&str, &str)]) -> Html {
    let harmless = [
        "Restart", "Redeploy", "Start", "Go back", "Update", "Enable", "Turn on",
    ];
    let confirm = confirm.or_else(|| {
        label
            .starts_with("Delete")
            .then_some("Delete this item? This cannot be undone.")
    });
    let danger = confirm.is_some() && !harmless.iter().any(|w| label.starts_with(w));
    html! {
        form.inline method="post" action=(url) data-confirm=[confirm] {
            @for (name, value) in fields { input type="hidden" name=(name) value=(value); }
            button.quiet.danger[danger] { (label) }
        }
    }
}

/// The one button on a page that does its main work.
pub fn main_action(url: &str, label: &str, confirm: Option<&str>) -> Html {
    html! {
        form.inline method="post" action=(url) data-confirm=[confirm] { button { (label) } }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_are_cut_at_their_own_headings() {
        let body = html! {
            p { "lead" }
            h2 { "One & two" }
            form { h2 { "inside" } input name="x"; textarea { "<h2>typed</h2>" } }
            h2 { "Three" }
            br;
        };
        let body = body.into_string();
        let (lead, sections) = split(&body);
        assert_eq!(lead, "<p>lead</p>");
        assert_eq!(sections[0].0, "One &amp; two");
        assert!(sections[0].1.ends_with("</form>"));
        assert_eq!(sections[1], ("Three", "<br>"));
        assert_eq!(sections.len(), 2);
        assert_eq!(split("plain"), ("plain", vec![]));
    }

    #[test]
    fn a_service_owns_the_pages_below_it() {
        let app = Some((Service::Application, "/applications/a1"));
        assert_eq!(service("/applications/a1"), app);
        assert_eq!(service("/applications/a1/logs"), app);
        assert_eq!(service("/applications"), None);
        let db = Some((Service::Database, "/databases/redis/r1"));
        assert_eq!(service("/databases/redis/r1/mounts/m"), db);
        assert_eq!(service("/databases/redis"), None);
    }

    #[test]
    fn the_menu_marks_one_entry() {
        let entries = [
            "/servers",
            "/servers/local/web",
            "/servers/local/web/files",
            "/compose",
            "/templates",
        ];
        let current = |path| current(entries.into_iter(), path);
        assert_eq!(current("/servers/x/web"), "/servers");
        assert_eq!(
            current("/servers/local/web/files"),
            "/servers/local/web/files"
        );
        assert_eq!(current("/servers/local/website"), "/servers");
        assert_eq!(current("/templates/1"), "/templates");
        assert_eq!(current("/other"), "");
    }
}
