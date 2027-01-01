//! Takes a large upload in small pieces and hands it on as one request. Servers in between end a
//! request that takes long, Traefik after 60 seconds, and a big file on a slow line needs longer.

use std::collections::HashMap;
use std::ffi::CString;
use std::io::{self, SeekFrom};
use std::mem::MaybeUninit;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{FromRequestParts, Request, State};
use axum::http::{HeaderMap, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::stream;
use serde_json::{Value, json};
use tokio::fs::{File, OpenOptions};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

use crate::auth::User;
use crate::error::{AppError, AppResult, bad};
use crate::uploads::Temporary;
use crate::util::random;
use crate::{App, api};

/// The upload that a piece belongs to, or `NEW`.
const ID: &str = "x-upload";
const NEW: &str = "new";
const AT: &str = "x-upload-at";
const SIZE: &str = "x-upload-size";

const LARGEST_PIECE: usize = 8 << 20;
const LARGEST: u64 = 10 << 30;
/// What an upload leaves free, because the databases of this machine need it.
const SPARE: u64 = 1 << 30;
const AT_ONCE: usize = 8;
const FORGOTTEN: Duration = Duration::from_secs(1800);

struct Upload {
    file: Temporary,
    size: u64,
    got: u64,
}

type Shared = Arc<tokio::sync::Mutex<Upload>>;

struct Open {
    user: String,
    seen: Instant,
    upload: Shared,
}

static OPEN: LazyLock<Mutex<HashMap<String, Open>>> = LazyLock::new(Mutex::default);

enum Step {
    More(Value),
    Whole(File, u64),
}

pub async fn gather(State(app): State<App>, request: Request, next: Next) -> Response {
    if !request.headers().contains_key(ID) {
        return next.run(request).await;
    }
    let (mut parts, body) = request.into_parts();
    let step = async {
        let user = User::from_request_parts(&mut parts, &app).await?;
        let piece = to_bytes(body, LARGEST_PIECE)
            .await
            .map_err(|_| AppError::BadRequest("A piece of the upload did not arrive.".into()))?;
        take(&user.id, &parts.headers, piece).await
    };
    let (file, size) = match step.await {
        Ok(Step::Whole(file, size)) => (file, size),
        Ok(Step::More(answer)) => return Json(answer).into_response(),
        Err(e) => return api::refusal(e),
    };
    for name in [ID, AT, SIZE] {
        parts.headers.remove(name);
    }
    parts.headers.insert(header::CONTENT_LENGTH, size.into());
    let body = stream::try_unfold(file, |mut file| async {
        let mut data = vec![0; 64 * 1024];
        let read = file.read(&mut data).await?;
        data.truncate(read);
        Ok::<_, io::Error>((read > 0).then(|| (Bytes::from(data), file)))
    });
    next.run(Request::from_parts(parts, Body::from_stream(body)))
        .await
}

fn free_space(folder: &Path) -> Option<u64> {
    let folder = CString::new(folder.as_os_str().as_bytes()).ok()?;
    let mut found = MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: the path ends with a zero, and `found` is only read after the call has filled it.
    let found = unsafe {
        if libc::statvfs(folder.as_ptr(), found.as_mut_ptr()) != 0 {
            return None;
        }
        found.assume_init()
    };
    Some(found.f_bavail * found.f_frsize)
}

fn begin(user: &str, size: u64) -> AppResult<(String, Shared)> {
    if size > LARGEST {
        return bad("The upload is larger than 10 GB.");
    }
    if free_space(&std::env::temp_dir()).is_some_and(|free| free < size + SPARE) {
        return bad("The disk of this server has too little free space for this upload.");
    }
    let mut open = OPEN.lock().unwrap_or_else(PoisonError::into_inner);
    open.retain(|_, o| o.seen.elapsed() < FORGOTTEN);
    if open.values().filter(|o| o.user == user).count() >= AT_ONCE {
        return bad("Too many uploads at once. Wait until one has finished.");
    }
    let file = Temporary::new();
    let mut options = std::fs::OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&file.0)?;
    let upload: Shared = Arc::new(tokio::sync::Mutex::new(Upload { file, size, got: 0 }));
    let id = random(32);
    open.insert(
        id.clone(),
        Open {
            user: user.into(),
            seen: Instant::now(),
            upload: upload.clone(),
        },
    );
    Ok((id, upload))
}

fn find(user: &str, id: &str) -> AppResult<Shared> {
    let mut open = OPEN.lock().unwrap_or_else(PoisonError::into_inner);
    match open.get_mut(id).filter(|o| o.user == user) {
        Some(found) => {
            found.seen = Instant::now();
            Ok(found.upload.clone())
        }
        None => bad("OpenDeploy does not know this upload any more. Start it again."),
    }
}

/// Keeps a piece. One that came before is fine, because its answer may have been lost on the way.
/// An empty one says that all of them were sent.
async fn take(user: &str, headers: &HeaderMap, piece: Bytes) -> AppResult<Step> {
    let text = |name| headers.get(name).and_then(|v| v.to_str().ok());
    let number = |name| {
        let number = text(name).and_then(|v| v.parse::<u64>().ok());
        number.ok_or_else(|| AppError::BadRequest(format!("{name} must be a number.")))
    };
    let (id, upload) = match text(ID).unwrap_or("") {
        NEW => begin(user, number(SIZE)?)?,
        id => (id.to_string(), find(user, id)?),
    };
    let mut upload = upload.lock().await;
    if piece.is_empty() {
        if upload.got != upload.size {
            return bad("The upload is not complete.");
        }
        OPEN.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id);
        // The file loses its name with the upload, but what is open can still be read.
        return Ok(Step::Whole(File::open(&upload.file.0).await?, upload.size));
    }
    let at = number(AT)?;
    let end = at.saturating_add(piece.len() as u64);
    if at > upload.got || end > upload.size {
        return bad("The pieces of the upload do not fit together. Start it again.");
    }
    if end > upload.got {
        let mut file = OpenOptions::new().write(true).open(&upload.file.0).await?;
        file.seek(SeekFrom::Start(at)).await?;
        file.write_all(&piece).await?;
        file.flush().await?;
        upload.got = end;
    }
    Ok(Step::More(json!({"upload": id, "received": upload.got})))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn send(user: &str, id: &str, at: u64, piece: &'static [u8]) -> AppResult<Step> {
        let mut headers = HeaderMap::new();
        headers.insert(ID, id.parse().unwrap());
        headers.insert(AT, at.into());
        headers.insert(SIZE, 10.into());
        take(user, &headers, Bytes::from_static(piece)).await
    }

    fn received(step: AppResult<Step>) -> (String, u64) {
        match step {
            Ok(Step::More(answer)) => (
                answer["upload"].as_str().unwrap().into(),
                answer["received"].as_u64().unwrap(),
            ),
            _ => panic!("no answer to a piece"),
        }
    }

    #[tokio::test]
    async fn pieces_become_one_file() {
        let (id, got) = received(send("me", NEW, 0, b"abcd").await);
        assert_eq!(got, 4);
        assert!(send("someone else", &id, 4, b"efgh").await.is_err());
        assert!(send("me", &id, 5, b"fgh").await.is_err());
        assert!(send("me", &id, 4, b"").await.is_err());
        assert_eq!(received(send("me", &id, 4, b"efgh").await).1, 8);
        // Sent once more, because the answer did not arrive.
        assert_eq!(received(send("me", &id, 4, b"efgh").await).1, 8);
        assert!(send("me", &id, 8, b"ijk").await.is_err());
        assert_eq!(received(send("me", &id, 8, b"ij").await).1, 10);

        let Ok(Step::Whole(mut file, 10)) = send("me", &id, 10, b"").await else {
            panic!("the upload is not complete");
        };
        let mut all = String::new();
        file.read_to_string(&mut all).await.unwrap();
        assert_eq!(all, "abcdefghij");
        assert!(send("me", &id, 10, b"").await.is_err());
    }

    #[test]
    fn free_space_is_known() {
        assert!(free_space(&std::env::temp_dir()).is_some_and(|free| free > 0));
        assert!(free_space(Path::new("/does/not/exist")).is_none());
    }
}
