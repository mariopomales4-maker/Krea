//! Importar = copiar (o mover) archivos de fuera a las carpetas reales de la biblioteca.
//! Si no se elige carpeta, cada archivo va a la carpeta que corresponde por su nombre y tipo
//! (las mismas reglas que Krea 1.x: green screen, efectos, música, modelos 3D…).

use crate::commands::R;
use crate::AppState;
use krea_core::classify;
use krea_core::ops::{Mode, OnConflict};
use krea_core::{paths, Error};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOptions {
    paths: Vec<String>,
    /// "copy" (por defecto) o "move" (en 1.x: "reference" se trata como copia).
    mode: String,
    skip_duplicates: bool,
    category_id: Option<i64>,
    preserve_structure: Option<bool>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct ItemResult {
    path: String,
    status: &'static str,
    message: Option<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct ImportProgress {
    job_id: String,
    phase: &'static str,
    mode: String,
    total: usize,
    processed: usize,
    imported: usize,
    duplicates: usize,
    skipped: usize,
    errors: usize,
    current_path: Option<String>,
    results: Vec<ItemResult>,
    message: Option<String>,
}

#[tauri::command]
pub fn import_start(app: AppHandle, st: State<'_, AppState>, opts: ImportOptions) -> R<String> {
    let job = format!("import-{}", krea_core::db::now_ms());
    let cancel = Arc::new(AtomicBool::new(false));
    st.jobs.lock().insert(job.clone(), cancel.clone());
    let lib = st.lib.clone();
    if lib.roots().is_empty() {
        return Err(Error::Invalid("Primero elige o crea la carpeta de tu biblioteca (Ajustes › Carpetas).".into()));
    }
    let job2 = job.clone();
    std::thread::spawn(move || {
        let mut p = ImportProgress { job_id: job2.clone(), phase: "scanning", mode: opts.mode.clone(), ..Default::default() };
        let _ = app.emit("krea://import-progress", &p);
        let mode = if opts.mode == "move" { Mode::Move } else { Mode::Copy };
        let on_conflict = if opts.skip_duplicates { OnConflict::Skip } else { OnConflict::Rename };
        let target = opts.category_id.and_then(|id| lib.folder_path(id).ok());
        // «Automática» = las carpetas de siempre de la biblioteca creada por Krea (o la primera carpeta).
        let root = lib
            .list_roots()
            .ok()
            .and_then(|rs| rs.into_iter().find(|r| r.created).map(|r| PathBuf::from(r.path)))
            .unwrap_or_else(|| lib.roots()[0].path.clone());

        // Destino de cada elemento.
        let mut groups: BTreeMap<PathBuf, Vec<PathBuf>> = BTreeMap::new();
        for raw in &opts.paths {
            let src = PathBuf::from(raw);
            if lib.locate(&src).is_some() {
                p.results.push(ItemResult { path: raw.clone(), status: "already", message: Some("Ya está en la biblioteca.".into()) });
                p.skipped += 1;
                continue;
            }
            if src.is_dir() && (target.is_some() && opts.preserve_structure != Some(false)) {
                groups.entry(target.clone().unwrap()).or_default().push(src);
                continue;
            }
            let files: Vec<PathBuf> = if src.is_dir() {
                let mut v = Vec::new();
                let mut stack = vec![src.clone()];
                while let Some(d) = stack.pop() {
                    for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
                        let path = e.path();
                        let name = e.file_name().to_string_lossy().into_owned();
                        match e.file_type() {
                            Ok(t) if t.is_dir() && !classify::is_skipped_dir(&name) => stack.push(path),
                            Ok(t) if t.is_file() && !classify::is_junk(&name) => v.push(path),
                            _ => {}
                        }
                    }
                }
                v
            } else {
                vec![src.clone()]
            };
            for f in files {
                let dest = match &target {
                    Some(t) => t.clone(),
                    None => {
                        let kind = classify::kind_for_ext(&classify::ext_of(&f.file_name().unwrap_or_default().to_string_lossy()));
                        match classify::guess_folder(&paths::slashed(&f), kind) {
                            Some(name) => root.join(name),
                            None => root.clone(),
                        }
                    }
                };
                groups.entry(dest).or_default().push(f);
            }
        }
        p.total = groups.values().map(|v| v.len()).sum::<usize>() + p.skipped;
        p.processed = p.skipped;
        p.phase = "importing";
        let _ = app.emit("krea://import-progress", &p);
        for (dest, srcs) in groups {
            if let Err(e) = std::fs::create_dir_all(&dest) {
                p.errors += srcs.len();
                p.results.push(ItemResult { path: dest.display().to_string(), status: "error", message: Some(e.to_string()) });
                continue;
            }
            let n = srcs.len();
            match lib.transfer(&srcs, &dest, mode, on_conflict, &|_| {}, &cancel) {
                Ok(r) => {
                    p.imported += r.done;
                    p.duplicates += r.skipped;
                    p.errors += r.failed.len();
                    for f in r.failed {
                        p.results.push(ItemResult { path: f.path, status: "error", message: Some(f.message) });
                    }
                }
                Err(e) => {
                    p.errors += n;
                    p.results.push(ItemResult { path: dest.display().to_string(), status: "error", message: Some(e.to_string()) });
                }
            }
            p.processed += n;
            p.current_path = Some(dest.display().to_string());
            let _ = app.emit("krea://import-progress", &p);
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                p.phase = "cancelled";
                break;
            }
        }
        if p.phase != "cancelled" {
            p.phase = "done";
        }
        let _ = app.emit("krea://import-progress", &p);
        app.state::<AppState>().jobs.lock().remove(&job2);
        let _ = Path::new("");
    });
    Ok(job)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectItem {
    path: String,
    name: String,
    is_dir: bool,
    /// "new" (fuera de Krea), "inside" (ya está en una carpeta de Krea), "missing" (ya no existe).
    status: &'static str,
    /// Si es una carpeta que ya está en Krea: su id (para abrirla).
    folder_id: Option<i64>,
    /// Carpetas de Krea que quedan dentro de esta (se absorben al añadirla, sin perder nada).
    absorbs: Vec<String>,
}

/// Qué es cada cosa que se soltó o eligió para importar, sin tocar nada.
#[tauri::command]
pub async fn import_inspect(st: State<'_, AppState>, paths: Vec<String>) -> R<Vec<InspectItem>> {
    let lib = st.lib.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cats = crate::commands::categories(&lib)?;
        let roots = lib.roots();
        let mut out = Vec::new();
        for raw in paths {
            let p = PathBuf::from(&raw);
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| raw.clone());
            let Ok(meta) = std::fs::metadata(&p) else {
                out.push(InspectItem { path: raw, name, is_dir: false, status: "missing", folder_id: None, absorbs: vec![] });
                continue;
            };
            let key = paths::abs_key(&p);
            let inside = lib.locate(&p).is_some();
            let folder_id = if inside && meta.is_dir() { cats.iter().find(|c| paths::abs_key(Path::new(&c.path)) == key).map(|c| c.id) } else { None };
            let absorbs = if meta.is_dir() && !inside {
                roots.iter().filter(|r| paths::is_under(&r.key, &key)).map(|r| r.name.clone()).collect()
            } else {
                vec![]
            };
            out.push(InspectItem { path: raw, name, is_dir: meta.is_dir(), status: if inside { "inside" } else { "new" }, folder_id, absorbs });
        }
        Ok(out)
    })
    .await
    .map_err(|e| Error::Invalid(e.to_string()))?
}
