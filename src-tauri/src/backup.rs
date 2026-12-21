//! Copias de seguridad del catálogo (etiquetas, favoritos, notas, colecciones, ajustes).
//! Una al día, automática, en `Documentos\Krea\Copias de seguridad`. Nunca incluyen tus archivos:
//! esos siguen en sus carpetas reales.

use crate::commands::R;
use crate::AppState;
use krea_core::{db, Error, Library};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

fn backup_dir(documents: &Path) -> PathBuf {
    documents.join("Krea").join("Copias de seguridad")
}

fn make_backup(lib: &Library, documents: &Path, kind: &str) -> R<PathBuf> {
    let dir = backup_dir(documents);
    std::fs::create_dir_all(&dir).map_err(|e| Error::io("Crear la carpeta de copias", &dir, e))?;
    let secs = db::now_ms() / 1000;
    let dest = dir.join(format!("Krea2-{kind}-{secs}.sqlite"));
    // VACUUM INTO crea una copia coherente aunque la base de datos esté en uso.
    let c = rusqlite_vacuum(lib, &dest)?;
    // Se conservan las 10 más recientes.
    let mut all: Vec<PathBuf> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("Krea2-")).unwrap_or(false))
        .collect();
    all.sort();
    while all.len() > 10 {
        let _ = std::fs::remove_file(all.remove(0));
    }
    Ok(c)
}

fn rusqlite_vacuum(lib: &Library, dest: &Path) -> R<PathBuf> {
    lib.vacuum_into(dest)?;
    Ok(dest.to_path_buf())
}

/// Al abrir Krea: una copia si la última tiene más de un día.
pub fn auto_backup(lib: &Library, documents: &Path) -> Option<String> {
    let last: i64 = lib.get_setting("backup.last").ok().flatten().and_then(|v| v.parse().ok()).unwrap_or(0);
    if db::now_ms() - last < 86_400_000 {
        return None;
    }
    match make_backup(lib, documents, "auto") {
        Ok(_) => {
            let _ = lib.set_setting("backup.last", &db::now_ms().to_string());
            None
        }
        Err(e) => Some(format!("No se pudo crear la copia de seguridad automática: {e}")),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    path: String,
    created_at: i64,
    size: u64,
}

#[tauri::command]
pub fn backup_list(st: State<'_, AppState>) -> Vec<BackupEntry> {
    let dir = backup_dir(&st.documents_dir);
    let mut v: Vec<BackupEntry> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("Krea2-"))
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            let created = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64;
            Some(BackupEntry { path: e.path().display().to_string(), created_at: created, size: m.len() })
        })
        .collect();
    v.sort_by_key(|b| -b.created_at);
    v
}

#[tauri::command]
pub async fn backup_run(st: State<'_, AppState>) -> R<String> {
    let lib = st.lib.clone();
    let docs = st.documents_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let p = make_backup(&lib, &docs, "manual")?;
        let _ = lib.set_setting("backup.last", &db::now_ms().to_string());
        Ok(p.display().to_string())
    })
    .await
    .map_err(|e| Error::Invalid(e.to_string()))?
}

#[tauri::command]
pub fn backup_open(app: AppHandle, st: State<'_, AppState>) -> R<()> {
    let dir = backup_dir(&st.documents_dir);
    let _ = std::fs::create_dir_all(&dir);
    app.opener().open_path(dir.display().to_string(), None::<&str>).map_err(|e| Error::Invalid(e.to_string()))
}
