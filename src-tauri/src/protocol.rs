//! Protocolo `krea://` (en Windows `http://krea.localhost/…`): miniaturas, archivos originales,
//! vistas previas y archivos relacionados de modelos 3D. Admite peticiones por rangos (Range),
//! así el vídeo y el audio permiten saltar a cualquier punto y nunca se cargan enteros en memoria.

use crate::AppState;
use krea_core::classify;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};

/// Tamaño máximo de cada tramo servido a la vez (el reproductor pide el siguiente cuando lo necesita).
const CHUNK: u64 = 2 * 1024 * 1024;

pub fn handle<R: Runtime>(ctx: UriSchemeContext<'_, R>, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = ctx.app_handle().clone();
    std::thread::spawn(move || {
        let resp = match respond(&app, &req) {
            Ok(r) => r,
            Err((code, msg)) => Response::builder().status(code).header(header::CONTENT_TYPE, "text/plain; charset=utf-8").body(msg.into_bytes()).unwrap(),
        };
        responder.respond(resp);
    });
}

type Res = std::result::Result<Response<Vec<u8>>, (StatusCode, String)>;

fn not_found() -> (StatusCode, String) {
    (StatusCode::NOT_FOUND, "No encontrado".into())
}

fn respond<R: Runtime>(app: &tauri::AppHandle<R>, req: &Request<Vec<u8>>) -> Res {
    let st = app.state::<AppState>();
    let path = req.uri().path();
    let parts: Vec<String> = path
        .trim_start_matches('/')
        .split('/')
        .map(|s| percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned())
        .collect();
    // En Linux/macOS la URL es krea://media/12 (el «host» es el primer segmento).
    let host = req.uri().host().unwrap_or("");
    let parts: Vec<String> = if host != "localhost" && host != "krea.localhost" && !host.is_empty() {
        std::iter::once(host.to_string()).chain(parts).collect()
    } else {
        parts
    };
    let id = |i: usize| parts.get(i).and_then(|s| s.parse::<i64>().ok()).ok_or_else(not_found);
    match parts.first().map(String::as_str) {
        Some("thumb") => {
            let file = st.lib.thumb_file(id(1)?).ok_or_else(not_found)?;
            serve(req, &file, true)
        }
        Some("media") | Some("m") => {
            let file = st.lib.asset_path(id(1)?).map_err(|_| not_found())?;
            serve(req, &file, false)
        }
        Some("proxy") | Some("p") => {
            let aid = id(1)?;
            let file = latest_proxy(&st.cache_dir, aid).ok_or_else(not_found)?;
            serve(req, &file, false)
        }
        Some("dep") => {
            // Archivo relacionado de un modelo (texturas, .bin, .mtl): solo dentro de su carpeta.
            let main = st.lib.asset_path(id(1)?).map_err(|_| not_found())?;
            let base = main.parent().ok_or_else(not_found)?.to_path_buf();
            let rel: PathBuf = parts[2..].iter().collect();
            let full = base.join(rel);
            let canon_base = std::fs::canonicalize(&base).map_err(|_| not_found())?;
            let canon = std::fs::canonicalize(&full).map_err(|_| not_found())?;
            if !canon.starts_with(&canon_base) {
                return Err((StatusCode::FORBIDDEN, "Fuera de la carpeta del modelo".into()));
            }
            serve(req, &canon, false)
        }
        Some("brand") => {
            let kind = parts.get(1).cloned().unwrap_or_default();
            if !["logo", "avatar", "banner"].contains(&kind.as_str()) {
                return Err(not_found());
            }
            let dir = st.data_dir.join("branding");
            let file = std::fs::read_dir(&dir)
                .ok()
                .and_then(|it| it.flatten().map(|e| e.path()).find(|p| p.file_stem().map(|s| s == kind.as_str()).unwrap_or(false)))
                .ok_or_else(not_found)?;
            serve(req, &file, false)
        }
        _ => Err(not_found()),
    }
}

fn latest_proxy(cache: &Path, id: i64) -> Option<PathBuf> {
    let dir = cache.join("proxies");
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let n = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            n.starts_with(&format!("{id}-")) && !n.contains(".tmp")
        })
        .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
}

fn serve(req: &Request<Vec<u8>>, file: &Path, immutable: bool) -> Res {
    let mut f = std::fs::File::open(file).map_err(|_| not_found())?;
    let total = f.metadata().map(|m| m.len()).map_err(|_| not_found())?;
    let ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mime = classify::mime_for(&ext);
    let cache = if immutable { "public, max-age=31536000, immutable" } else { "no-cache" };
    let range = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|v| parse_range(v, total));
    let base = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, cache)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    match range {
        Some((start, end)) => {
            let end = end.min(start + CHUNK - 1).min(total.saturating_sub(1));
            let len = end + 1 - start;
            f.seek(SeekFrom::Start(start)).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let mut buf = vec![0u8; len as usize];
            f.read_exact(&mut buf).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            Ok(base
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"))
                .header(header::CONTENT_LENGTH, len.to_string())
                .body(buf)
                .unwrap())
        }
        None => {
            // Sin rango (imágenes, modelos 3D): archivo completo.
            let mut buf = Vec::with_capacity(total as usize);
            f.read_to_end(&mut buf).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            Ok(base.status(StatusCode::OK).header(header::CONTENT_LENGTH, total.to_string()).body(buf).unwrap())
        }
    }
}

/// `bytes=inicio-fin` (también `bytes=inicio-` y `bytes=-sufijo`).
fn parse_range(v: &str, total: u64) -> Option<(u64, u64)> {
    let spec = v.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    if total == 0 {
        return None;
    }
    if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        return Some((total.saturating_sub(n), total - 1));
    }
    let start: u64 = a.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if b.is_empty() { total - 1 } else { b.parse::<u64>().ok()?.min(total - 1) };
    (end >= start).then_some((start, end))
}

#[cfg(test)]
mod tests {
    #[test]
    fn ranges() {
        assert_eq!(super::parse_range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(super::parse_range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(super::parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(super::parse_range("bytes=200-", 100), None);
    }
}
