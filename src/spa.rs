use axum::body::Bytes;
use axum::extract::Path;
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use include_dir::{Dir, include_dir};

static DIST: Dir = include_dir!("$CARGO_MANIFEST_DIR/web/dist");

fn file(path: &str, cache: &str) -> Response {
    let Some(file) = DIST.get_file(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = match path.rsplit('.').next().unwrap_or("") {
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        _ => "application/octet-stream",
    };
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache)
        .body(axum::body::Body::from(Bytes::copy_from_slice(
            file.contents(),
        )))
        .unwrap()
}

pub async fn root_file(uri: Uri, Path(path): Path<String>) -> Response {
    if let Some(rest) = uri.path().strip_prefix("/v2/") {
        let target = format!("/{rest}");
        let target = if uri.query().is_some_and(|q| !q.is_empty()) {
            format!("{target}?{}", uri.query().unwrap_or(""))
        } else {
            target
        };
        return axum::response::Redirect::to(&target).into_response();
    }
    if path.contains("..") || DIST.get_file(&path).is_none() {
        return index(uri).await;
    }
    file(&path, "public, max-age=3600")
}

pub async fn asset(Path(path): Path<String>) -> Response {
    let target = format!("assets/{path}");
    let (name, cache) = if DIST.get_file(&target).is_some() {
        (target, "public, max-age=31536000, immutable")
    } else {
        (path, "public, max-age=3600")
    };
    file(&name, cache)
}

pub async fn index(uri: Uri) -> Response {
    if let Some(rest) = uri.path().strip_prefix("/v2/") {
        let target = format!("/{rest}");
        let target = if uri.query().is_some_and(|q| !q.is_empty()) {
            format!("{target}?{}", uri.query().unwrap_or(""))
        } else {
            target
        };
        return axum::response::Redirect::to(&target).into_response();
    }
    if uri.path().starts_with("/api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut response = file("index.html", "no-cache");
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    response
}
