use axum::body::Body;
use axum::extract::{Multipart, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::io::ReaderStream;

use crate::state::AppState;

#[derive(Serialize)]
pub struct FolderDto {
    id: String,
    name: String,
}

/// GET /api/folders
pub async fn list_folders(State(state): State<AppState>) -> impl IntoResponse {
    let roots: Vec<FolderDto> = state
        .folders()
        .iter()
        .map(|folder| FolderDto {
            id: folder.id.clone(),
            name: folder.name.clone(),
        })
        .collect();

    axum::Json(roots)
}

#[derive(Deserialize)]
pub struct BrowseQuery {
    root: String,
    #[serde(default)]
    path: String,
}

#[derive(Serialize)]
pub struct EntryDto {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
}

/// GET /api/browse?root=<id>&path=<relative>
pub async fn browse(
    State(state): State<AppState>,
    Query(query): Query<BrowseQuery>,
) -> Result<impl IntoResponse, StatusCode> {
    let root = state.root_by_id(&query.root).ok_or(StatusCode::NOT_FOUND)?;
    let dir = resolve_existing(&root.path, &query.path)?;
    if !dir.is_dir() {
        return Err(StatusCode::BAD_REQUEST);
    }

    let mut entries = Vec::new();
    let mut read_dir = tokio::fs::read_dir(&dir)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    while let Ok(Some(entry)) = read_dir.next_entry().await {
        let Ok(metadata) = entry.metadata().await else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel_path = if query.path.is_empty() {
            name.clone()
        } else {
            format!("{}/{name}", query.path.trim_end_matches('/'))
        };
        entries.push(EntryDto {
            name,
            path: rel_path,
            is_dir: metadata.is_dir(),
            size: metadata.len(),
        });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));

    Ok(axum::Json(entries))
}

/// GET /api/download?root=<id>&path=<relative>
pub async fn download(
    State(state): State<AppState>,
    Query(query): Query<FileQuery>,
) -> Result<Response, StatusCode> {
    let root = state.root_by_id(&query.root).ok_or(StatusCode::NOT_FOUND)?;

    let file_path = resolve_existing(&root.path, &query.path)?;

    if !file_path.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }

    let file = tokio::fs::File::open(&file_path)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let len = file
        .metadata()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .len();

    let body = Body::from_stream(ReaderStream::new(file));

    let filename = file_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());

    let mime = mime_guess::from_path(&file_path).first_or_octet_stream();

    let headers = [
        (header::CONTENT_TYPE, mime.to_string()),
        (header::CONTENT_LENGTH, len.to_string()),
        (header::CONTENT_DISPOSITION, content_disposition(&filename)),
    ];

    Ok((headers, body).into_response())
}

#[derive(Deserialize)]
pub struct UploadQuery {
    root: String,
    #[serde(default)]
    path: String,
}

/// POST /api/upload?root=<id>&path=<relative-dir>
pub async fn upload(
    State(state): State<AppState>,
    Query(query): Query<UploadQuery>,
    mut multipart: Multipart,
) -> Result<StatusCode, StatusCode> {
    let root = state.root_by_id(&query.root).ok_or(StatusCode::NOT_FOUND)?;
    let dir = resolve_existing(&root.path, &query.path)?;

    if !dir.is_dir() {
        return Err(StatusCode::BAD_REQUEST);
    }

    while let Some(mut field) = multipart.next_field().await.map_err(|err| err.status())? {
        let Some(file_name) = field.file_name().map(str::to_string) else {
            continue;
        };

        let safe_name = sanitize_filename(&file_name);
        let dest = dir.join(&safe_name);

        let mut file = tokio::fs::File::create(&dest)
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

        let result: Result<(), StatusCode> = async {
            while let Some(chunk) = field.chunk().await.map_err(|err| err.status())? {
                file.write_all(&chunk)
                    .await
                    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            }
            file.flush()
                .await
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            Ok(())
        }
        .await;

        if let Err(status) = result {
            drop(file);
            let _ = tokio::fs::remove_file(&dest).await;
            return Err(status);
        }
    }

    Ok(StatusCode::OK)
}

#[derive(Deserialize)]
pub struct FileQuery {
    root: String,
    path: String,
}

/// GET /api/stream?root=<id>&path=<relative>
pub async fn stream(
    State(state): State<AppState>,
    Query(query): Query<FileQuery>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    let root = state.root_by_id(&query.root).ok_or(StatusCode::NOT_FOUND)?;
    let file_path = resolve_existing(&root.path, &query.path)?;

    if !file_path.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }

    let mut file = tokio::fs::File::open(&file_path)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let total = file
        .metadata()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .len();

    let filename = file_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let mime = mime_guess::from_path(&file_path).first_or_octet_stream();
    let disposition = content_disposition_inline(&filename);

    if let Some(range) = headers.get(header::RANGE) {
        let range = range.to_str().map_err(|_| StatusCode::BAD_REQUEST)?;
        let (start, end) =
            parse_byte_range(range, total).ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;

        file.seek(SeekFrom::Start(start))
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

        let len = end - start + 1;
        let body = Body::from_stream(ReaderStream::new(file.take(len)));

        return Ok((
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_TYPE, mime.to_string()),
                (header::CONTENT_LENGTH, len.to_string()),
                (header::ACCEPT_RANGES, "bytes".to_string()),
                (
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{total}"),
                ),
                (header::CONTENT_DISPOSITION, disposition),
            ],
            body,
        )
            .into_response());
    }

    let body = Body::from_stream(ReaderStream::new(file));
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, mime.to_string()),
            (header::CONTENT_LENGTH, total.to_string()),
            (header::ACCEPT_RANGES, "bytes".to_string()),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        body,
    )
        .into_response())
}

fn resolve_existing(root: &Path, rel: &str) -> Result<PathBuf, StatusCode> {
    if rel.contains("..") || Path::new(rel).is_absolute() {
        return Err(StatusCode::BAD_REQUEST);
    }

    let root_canon = root.canonicalize().map_err(|_| StatusCode::NOT_FOUND)?;

    let candidate = if rel.is_empty() {
        root_canon.clone()
    } else {
        root_canon.join(rel)
    };

    let candidate_canon = candidate
        .canonicalize()
        .map_err(|_| StatusCode::NOT_FOUND)?;

    if !candidate_canon.starts_with(&root_canon) {
        return Err(StatusCode::FORBIDDEN);
    }

    Ok(candidate_canon)
}

fn sanitize_filename(name: &str) -> String {
    Path::new(name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty() && n != "." && n != "..")
        .unwrap_or_else(|| "file".to_string())
}

fn content_disposition(filename: &str) -> String {
    content_disposition_with_kind("attachment", filename)
}

fn content_disposition_inline(filename: &str) -> String {
    content_disposition_with_kind("inline", filename)
}

fn content_disposition_with_kind(kind: &str, filename: &str) -> String {
    let mut fallback = String::with_capacity(filename.len());
    for b in filename.bytes() {
        let c = match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'.' | b'-' | b'_' | b' ' => b as char,
            _ => '_',
        };
        fallback.push(c);
    }
    if fallback.trim().is_empty() {
        fallback = "file".to_string();
    }

    let mut encoded = String::with_capacity(filename.len());
    for b in filename.bytes() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'.' | b'-' | b'_' => {
                encoded.push(b as char);
            }
            b' ' => encoded.push_str("%20"),
            _ => {
                encoded.push('%');
                encoded.push_str(&format!("{b:02X}"));
            }
        }
    }

    format!("{kind}; filename=\"{fallback}\"; filename*=UTF-8''{encoded}")
}

fn parse_byte_range(value: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }

    let bytes = value.trim().strip_prefix("bytes=")?;
    let range = bytes.split(',').next()?.trim();
    let (start_s, end_s) = range.split_once('-')?;

    if start_s.is_empty() {
        let suffix: u64 = end_s.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let len = suffix.min(total);
        return Some((total - len, total - 1));
    }

    let start: u64 = start_s.trim().parse().ok()?;
    if start >= total {
        return None;
    }

    let end = if end_s.is_empty() {
        total - 1
    } else {
        end_s.trim().parse::<u64>().ok()?.min(total - 1)
    };

    if start > end {
        return None;
    }

    Some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_filename_keeps_plain_name() {
        assert_eq!(sanitize_filename("report.txt"), "report.txt");
    }

    #[test]
    fn sanitize_filename_takes_basename_from_path() {
        assert_eq!(sanitize_filename("folder/subdir/photo.jpg"), "photo.jpg");
        assert_eq!(
            sanitize_filename("folder\\subdir\\photo.jpg"),
            "folder\\subdir\\photo.jpg"
        );
    }

    #[test]
    fn sanitize_filename_rejects_empty_and_dots() {
        assert_eq!(sanitize_filename(""), "file");
        assert_eq!(sanitize_filename("."), "file");
        assert_eq!(sanitize_filename(".."), "file");
    }

    #[test]
    fn sanitize_filename_preserves_unicode_name() {
        assert_eq!(sanitize_filename("отчёт 2026.pdf"), "отчёт 2026.pdf");
    }

    #[test]
    fn content_disposition_uses_attachment_kind() {
        let value = content_disposition("hello.txt");
        assert!(value.starts_with("attachment; "));
        assert!(value.contains("filename=\"hello.txt\""));
        assert!(value.contains("filename*=UTF-8''hello.txt"));
    }

    #[test]
    fn content_disposition_inline_uses_inline_kind() {
        let value = content_disposition_inline("hello.txt");
        assert!(value.starts_with("inline; "));
        assert!(value.contains("filename=\"hello.txt\""));
    }

    #[test]
    fn content_disposition_with_kind_builds_ascii_fallback_and_utf8_encoded_name() {
        let value = content_disposition_with_kind("attachment", "my file (1).txt");
        assert_eq!(
            value,
            "attachment; filename=\"my file _1_.txt\"; filename*=UTF-8''my%20file%20%281%29.txt"
        );
    }

    #[test]
    fn content_disposition_with_kind_sanitizes_non_ascii_fallback_and_percent_encodes() {
        let value = content_disposition_with_kind("inline", "отчёт.txt");
        // Each non-ASCII UTF-8 byte becomes '_' in fallback ("отчёт" = 5 chars, 10 UTF-8 bytes).
        assert_eq!(
            value,
            "inline; filename=\"__________.txt\"; filename*=UTF-8''%D0%BE%D1%82%D1%87%D1%91%D1%82.txt"
        );
    }

    #[test]
    fn content_disposition_with_kind_falls_back_to_file_when_name_is_empty() {
        let value = content_disposition_with_kind("attachment", "");
        assert_eq!(value, "attachment; filename=\"file\"; filename*=UTF-8''");
    }

    #[test]
    fn parse_byte_range_handles_open_end() {
        assert_eq!(parse_byte_range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(parse_byte_range("bytes=10-", 100), Some((10, 99)));
    }

    #[test]
    fn parse_byte_range_handles_closed_range() {
        assert_eq!(parse_byte_range("bytes=0-0", 100), Some((0, 0)));
        assert_eq!(parse_byte_range("bytes=10-20", 100), Some((10, 20)));
    }

    #[test]
    fn parse_byte_range_clamps_end_to_file_size() {
        assert_eq!(parse_byte_range("bytes=90-200", 100), Some((90, 99)));
    }

    #[test]
    fn parse_byte_range_handles_suffix_range() {
        assert_eq!(parse_byte_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_byte_range("bytes=-200", 100), Some((0, 99)));
    }

    #[test]
    fn parse_byte_range_uses_first_range_when_multiple_present() {
        assert_eq!(parse_byte_range("bytes=0-9,20-29", 100), Some((0, 9)));
    }

    #[test]
    fn parse_byte_range_rejects_invalid_ranges() {
        assert_eq!(parse_byte_range("bytes=100-", 100), None);
        assert_eq!(parse_byte_range("bytes=50-40", 100), None);
        assert_eq!(parse_byte_range("bytes=-0", 100), None);
        assert_eq!(parse_byte_range("bytes=abc-def", 100), None);
        assert_eq!(parse_byte_range("items=0-10", 100), None);
        assert_eq!(parse_byte_range("bytes=0-10", 0), None);
    }
}
