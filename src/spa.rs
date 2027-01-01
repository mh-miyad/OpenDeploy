//! The web interface, which is compiled into the program.

use axum::body::Bytes;
use axum::extract::{Path, Request};
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Redirect, Response};
use include_dir::{Dir, include_dir};

static DIST: Dir = include_dir!("$CARGO_MANIFEST_DIR/web/dist");

/// Addresses of the interface. Those that end with a slash also stand for everything below them.
const PAGES: &[&str] = &[
    "/",
    "/accept-invitation",
    "/accept-invitation/",
    "/agents",
    "/dashboard",
    "/dashboard/",
    "/docker",
    "/files",
    "/home",
    "/infrastructure",
    "/infrastructure/",
    "/invitation",
    "/login",
    "/mcp-consent",
    "/models",
    "/monitoring",
    "/onboarding",
    "/ownership-transfer",
    "/profile",
    "/profile/",
    "/project/",
    "/projects",
    "/register",
    "/reset-password",
    "/schedules",
    "/send-reset-password",
    "/services",
    "/settings",
    "/settings/",
    "/setup",
    "/sign-in-requirement",
    "/swagger",
];

/// Styles come from the libraries for menus, charts and terminals, which write them into the page.
/// Forms may leave for the settings of a Git host, where the app of this server is created.
const POLICY: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; \
    font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https:";

fn covers(page: &str, path: &str) -> bool {
    page == path || (page.len() > 1 && page.ends_with('/') && path.starts_with(page))
}

/// Whether a browser opens an address of the interface. The same address may also answer programs.
pub fn is_page(request: &Request) -> bool {
    let path = request.uri().path();
    request
        .headers()
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("text/html"))
        && PAGES.iter().any(|page| covers(page, path))
}

pub fn page(uri: &Uri) -> Response {
    let to = match uri.path() {
        "/login" => "/",
        "/setup" => "/register",
        "/dashboard" => "/home",
        // Pages of the first interface, which the new one finds under their address in Dokploy.
        "/docker" => "/dashboard/docker",
        "/monitoring" => "/dashboard/monitoring",
        "/schedules" => "/dashboard/schedules",
        _ => {
            let mut response = file("index.html", "no-cache");
            response.headers_mut().insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(POLICY),
            );
            return response;
        }
    };
    let query = uri.query().map(|q| format!("?{q}")).unwrap_or_default();
    Redirect::to(&format!("{to}{query}")).into_response()
}

fn file(path: &str, cache: &str) -> Response {
    let Some(file) = DIST.get_file(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    };
    (
        [(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, cache)],
        Bytes::from_static(file.contents()),
    )
        .into_response()
}

pub async fn root_file(uri: Uri, Path(path): Path<String>) -> Response {
    if DIST.get_file(&path).is_some() {
        return file(&path, "public, max-age=3600");
    }
    index(uri).await
}

pub async fn asset(Path(path): Path<String>) -> Response {
    file(
        &format!("assets/{path}"),
        "public, max-age=31536000, immutable",
    )
}

pub async fn index(uri: Uri) -> Response {
    if uri.path().starts_with("/api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut response = page(&uri);
    // The interface shows its own page for an address that does not exist.
    if !PAGES.iter().any(|page| covers(page, uri.path())) {
        *response.status_mut() = StatusCode::NOT_FOUND;
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opened(path: &str, accept: &str) -> bool {
        let request = Request::builder().uri(path).header(header::ACCEPT, accept);
        is_page(&request.body(axum::body::Body::empty()).unwrap())
    }

    #[test]
    fn browsers_get_the_interface() {
        for path in [
            "/",
            "/dashboard",
            "/projects",
            "/project/abc?environmentId=x",
            "/settings/profile",
            "/setup?from=x",
        ] {
            assert!(opened(path, "text/html,*/*"), "{path}");
            assert!(!opened(path, "*/*"), "{path}");
        }
        for path in ["/api/trpc/user.get", "/firewall", "/projectsx", "/project"] {
            assert!(!opened(path, "text/html"), "{path}");
        }
    }

    #[test]
    fn old_addresses_lead_to_the_new_pages() {
        let to = |uri: &str| {
            let response = page(&uri.parse().unwrap());
            response.headers()[header::LOCATION]
                .to_str()
                .unwrap()
                .to_string()
        };
        assert_eq!(to("/setup?from=x"), "/register?from=x");
        assert_eq!(to("/login"), "/");
        assert_eq!(to("/dashboard"), "/home");
    }
}
