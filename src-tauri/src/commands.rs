//! Comandos que la interfaz llama con `invoke`. Todo lo que puede tardar se ejecuta fuera del hilo
//! principal (`spawn_blocking`), así la ventana nunca se congela.

use crate::{find_tools, AppState};
use krea_core::classify;
use krea_core::ops::{Mode, OnConflict, OpGroupInfo, OpReport, Progress};
use krea_core::query::{AssetFull, AssetPatch, CollectionInfo, Counts, Query};
use krea_core::{Error, Library};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

pub type R<T> = std::result::Result<T, Error>;

pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        app_info, app_ready, app_notes, app_open_data_folder, kv_get, kv_set, log_js, e2e_mode,
        library_query, library_get, library_material, library_counts, library_update, library_set_tags, library_bulk,
        library_reanalyze, library_client_meta, library_mark_used,
        folders_list, folder_create, folder_rename, folder_trash, folder_style, folder_reorder,
        fs_plan, fs_transfer, fs_trash, fs_undo, fs_history, fs_cancel, assets_paths,
        tags_list, tag_rename, tag_remove,
        collections_list, collection_create, collection_rename, collection_remove, collection_add, collection_remove_items,
        roots_list, root_add, root_create, root_remove, root_set_watch, sync_run, sync_set_enabled,
        media_waveform, media_prioritize, media_make_proxy, media_cancel_proxy, media_save_thumbnail, media_retry,
        files_open, files_reveal, files_drag_check, files_dependencies, files_export, files_export_with_deps, files_check_missing,
        cache_info, cache_clear, tools_set,
        crate::backup::backup_list, crate::backup::backup_run, crate::backup::backup_open,
        legacy_find, legacy_inspect, legacy_import, legacy_plan, legacy_organize, duplicates_find,
        crate::import::import_start,
        crate::import::import_inspect,
        crate::ai::ai_status, crate::ai::ai_set_key, crate::ai::ai_clear_key, crate::ai::ai_chat,
    ]
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| Error::Invalid(format!("Tarea interrumpida: {e}")))?
}

fn lib_of(st: &State<'_, AppState>) -> Arc<Library> {
    st.lib.clone()
}

// ------------------------------------------------------------------ app

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    path: Option<String>,
    ok: bool,
    version: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    user_data: String,
    db_path: String,
    cache_dir: String,
    ffmpeg: ToolInfo,
    ffprobe: ToolInfo,
    platform: String,
    schema_version: i64,
    migration: Option<Value>,
    root_folder_id: Option<i64>,
    roots: usize,
    legacy_path: Option<String>,
}

#[tauri::command]
pub async fn app_info(app: AppHandle, st: State<'_, AppState>) -> R<AppInfo> {
    let lib = lib_of(&st);
    let tools = st.worker.tools();
    let roaming = st.roaming_dir.clone();
    let data = st.data_dir.clone();
    let cache = st.cache_dir.clone();
    let version = app.package_info().version.to_string();
    blocking(move || {
        let roots = lib.list_roots()?;
        let probe = |p: &Option<PathBuf>| ToolInfo {
            path: p.as_ref().map(|x| x.display().to_string()),
            ok: p.as_ref().map(|x| krea_core::media::tool_version(x).is_some()).unwrap_or(false),
            version: p.as_ref().and_then(|x| krea_core::media::tool_version(x)),
        };
        Ok(AppInfo {
            version,
            user_data: data.display().to_string(),
            db_path: lib.db_path().display().to_string(),
            cache_dir: cache.display().to_string(),
            ffmpeg: probe(&tools.ffmpeg),
            ffprobe: probe(&tools.ffprobe),
            platform: std::env::consts::OS.into(),
            schema_version: krea_core::db::SCHEMA_VERSION,
            migration: None,
            root_folder_id: roots.iter().find(|r| r.created).and_then(|r| r.folder_id),
            roots: roots.len(),
            legacy_path: krea_core::legacy::find_legacy_db(&roaming).map(|p| p.display().to_string()),
        })
    })
    .await
}

/// La interfaz ya pintó: se muestra la ventana (sin destello blanco al abrir).
#[tauri::command]
pub fn app_ready(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Avisos del arranque (operaciones recuperadas, copia de seguridad…).
#[tauri::command]
pub fn app_notes(st: State<'_, AppState>) -> Vec<String> {
    std::mem::take(&mut *st.startup_notes.lock())
}

#[tauri::command]
pub fn app_open_data_folder(app: AppHandle, st: State<'_, AppState>) -> R<String> {
    let p = st.data_dir.display().to_string();
    app.opener().open_path(&p, None::<&str>).map_err(|e| Error::Invalid(e.to_string()))?;
    Ok(p)
}

/// Prueba automática de arrastre en Windows (CI): con KREA_E2E=1 la interfaz anota en el registro
/// dónde está cada cosa en pantalla. Sin esa variable no hace nada.
#[tauri::command]
pub fn e2e_mode() -> bool {
    std::env::var("KREA_E2E").map(|v| v == "1").unwrap_or(false)
}

/// Errores de la interfaz al registro de Krea (%LOCALAPPDATA%\\Krea\\logs\\krea.log), para poder diagnosticarlos.
#[tauri::command]
pub fn log_js(level: String, message: String) {
    let msg: String = message.chars().take(2000).collect();
    match level.as_str() {
        "error" => log::error!(target: "krea::ui", "{msg}"),
        "warn" => log::warn!(target: "krea::ui", "{msg}"),
        _ => log::info!(target: "krea::ui", "{msg}"),
    }
}

#[tauri::command]
pub fn kv_get(st: State<'_, AppState>, key: String) -> R<Option<String>> {
    st.lib.get_setting(&key)
}

#[tauri::command]
pub fn kv_set(st: State<'_, AppState>, key: String, value: String) -> R<()> {
    st.lib.set_setting(&key, &value)
}

// ------------------------------------------------------------------ biblioteca

#[derive(Serialize)]
pub struct QueryResult {
    groups: Vec<Vec<i64>>,
    total: usize,
}

#[tauri::command]
pub async fn library_query(st: State<'_, AppState>, q: Query, group_materials: bool) -> R<QueryResult> {
    let lib = lib_of(&st);
    blocking(move || {
        let (groups, total) = lib.query_groups(&q, group_materials)?;
        Ok(QueryResult { groups, total })
    })
    .await
}

#[tauri::command]
pub async fn library_get(st: State<'_, AppState>, ids: Vec<i64>) -> R<Vec<AssetFull>> {
    let lib = lib_of(&st);
    blocking(move || lib.assets_full(&ids)).await
}

#[tauri::command]
pub async fn library_material(st: State<'_, AppState>, key: String) -> R<Vec<AssetFull>> {
    let lib = lib_of(&st);
    blocking(move || {
        let ids: Vec<i64> = lib.material(&key)?.into_iter().map(|r| r.id).collect();
        lib.assets_full(&ids)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountsDto {
    #[serde(flatten)]
    c: Counts,
    uncategorized: i64,
}

#[tauri::command]
pub async fn library_counts(st: State<'_, AppState>) -> R<CountsDto> {
    let lib = lib_of(&st);
    blocking(move || {
        let c = lib.counts()?;
        // «Sin categoría»: archivos sueltos en la carpeta principal de una biblioteca creada por Krea.
        let mut uncategorized = 0;
        for (_, fid) in flat_roots(&lib)? {
            uncategorized += lib.count(&Query { folder_id: Some(fid), ..Default::default() })?;
        }
        Ok(CountsDto { c, uncategorized })
    })
    .await
}

#[tauri::command]
pub async fn library_update(st: State<'_, AppState>, ids: Vec<i64>, patch: AssetPatch) -> R<Vec<AssetFull>> {
    let lib = lib_of(&st);
    blocking(move || {
        lib.update_asset(&ids, &patch)?;
        lib.assets_full(&ids)
    })
    .await
}

/// Sustituye las etiquetas de un recurso por la lista dada.
#[tauri::command]
pub async fn library_set_tags(st: State<'_, AppState>, id: i64, tags: Vec<String>) -> R<Vec<AssetFull>> {
    let lib = lib_of(&st);
    blocking(move || {
        let current = lib.detail(id)?.tags;
        let remove: Vec<String> = current.iter().filter(|t| !tags.iter().any(|n| n.eq_ignore_ascii_case(t))).cloned().collect();
        lib.remove_tags(&[id], &remove)?;
        lib.add_tags(&[id], &tags)?;
        lib.assets_full(&[id])
    })
    .await
}

#[tauri::command]
pub async fn library_bulk(st: State<'_, AppState>, ids: Vec<i64>, add_tags: Vec<String>, remove_tags: Vec<String>, favorite: Option<bool>) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || {
        if !add_tags.is_empty() {
            lib.add_tags(&ids, &add_tags)?;
        }
        if !remove_tags.is_empty() {
            lib.remove_tags(&ids, &remove_tags)?;
        }
        if let Some(f) = favorite {
            lib.update_asset(&ids, &AssetPatch { favorite: Some(f), ..Default::default() })?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub fn library_reanalyze(st: State<'_, AppState>, ids: Vec<i64>) -> R<()> {
    st.lib.reanalyze(&ids)?;
    st.worker.prioritize(&ids);
    Ok(())
}

#[tauri::command]
pub fn library_client_meta(st: State<'_, AppState>, id: i64, duration: Option<f64>, width: Option<i64>, height: Option<i64>) -> R<()> {
    st.lib.client_meta(id, duration, width, height)
}

#[tauri::command]
pub fn library_mark_used(st: State<'_, AppState>, ids: Vec<i64>) -> R<()> {
    st.lib.mark_used(&ids)
}

// ------------------------------------------------------------------ carpetas

/// Carpeta real con la forma de `Category` de la interfaz (src/shared/types.ts).
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CategoryDto {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub sort: i64,
    pub parent_id: Option<i64>,
    pub depth: i64,
    pub own_count: i64,
    pub count: i64,
    pub section: &'static str,
    pub chroma: bool,
    pub own_chroma: bool,
    pub root_id: i64,
    pub path: String,
    /// Carpeta que el usuario añadió a Krea (la principal de su árbol): se puede quitar de Krea,
    /// pero no moverla dentro de otra ni enviarla a la Papelera desde Krea.
    pub is_root: bool,
}

const PALETTE: [&str; 10] = ["#e11d2e", "#22c55e", "#3b82f6", "#a855f7", "#f59e0b", "#06b6d4", "#ec4899", "#84cc16", "#f97316", "#14b8a6"];
const CHROMA_NAMES: [&str; 6] = ["green screen", "green screens", "transiciones", "overlays", "animaciones", "chroma"];

fn is_3d_name(n: &str) -> bool {
    let n = classify::normalize_for_search(n);
    n == "3d" || n.contains("modelos") || n.contains("textura") || n.contains("materiales") || n.contains("models")
}

/// Raíces cuyas carpetas se muestran directamente (bibliotecas creadas por Krea): (id de raíz, id de su carpeta).
fn flat_roots(lib: &Library) -> R<Vec<(i64, i64)>> {
    Ok(lib.list_roots()?.into_iter().filter(|r| r.created).filter_map(|r| r.folder_id.map(|f| (r.id, f))).collect())
}

pub fn categories(lib: &Library) -> R<Vec<CategoryDto>> {
    let folders = lib.folders()?;
    let roots = lib.roots();
    let flat: std::collections::HashSet<i64> = flat_roots(lib)?.into_iter().map(|(r, _)| r).collect();
    let root_paths: HashMap<i64, PathBuf> = roots.iter().map(|r| (r.id, r.path.clone())).collect();
    let by_id: HashMap<i64, &krea_core::query::FolderInfo> = folders.iter().map(|f| (f.id, f)).collect();
    let hidden = |f: &krea_core::query::FolderInfo| f.parent_id.is_none() && flat.contains(&f.root_id);
    let visible_parent = |f: &krea_core::query::FolderInfo| -> Option<i64> {
        let p = f.parent_id?;
        let parent = by_id.get(&p)?;
        if hidden(parent) {
            None
        } else {
            Some(p)
        }
    };
    let mut out: Vec<CategoryDto> = Vec::new();
    for f in &folders {
        if hidden(f) {
            continue; // biblioteca creada por Krea: sus carpetas son las principales
        }
        // Profundidad, sección y chroma heredados de los antepasados.
        let mut depth = 0;
        let mut top = f;
        let mut chroma = f.chroma || CHROMA_NAMES.contains(&classify::normalize_for_search(&f.name).as_str());
        let mut cur = f;
        while let Some(p) = visible_parent(cur) {
            depth += 1;
            let pf = by_id[&p];
            chroma |= pf.chroma || CHROMA_NAMES.contains(&classify::normalize_for_search(&pf.name).as_str());
            top = pf;
            cur = pf;
        }
        let default_color = classify::DEFAULT_FOLDERS.iter().find(|(n, _, _)| n.eq_ignore_ascii_case(&f.name)).map(|(_, c, _)| c.to_string());
        let color = f.color.clone().or(default_color).unwrap_or_else(|| PALETTE[(f.id as usize) % PALETTE.len()].to_string());
        out.push(CategoryDto {
            id: f.id,
            name: f.name.clone(),
            color,
            sort: f.sort.unwrap_or(10_000),
            parent_id: visible_parent(f),
            depth,
            own_count: f.files,
            count: f.files,
            section: if is_3d_name(&top.name) { "3d" } else { "media" },
            chroma,
            own_chroma: f.chroma,
            root_id: f.root_id,
            path: root_paths.get(&f.root_id).map(|r| krea_core::paths::abs_of(r, &f.rel).display().to_string()).unwrap_or_default(),
            is_root: f.parent_id.is_none(),
        });
    }
    // Orden de árbol (como espera la barra lateral): cada carpeta seguida de sus subcarpetas, y entre
    // hermanas primero el orden personalizado y después el alfabético (sin tildes ni mayúsculas).
    out.sort_by(|a, b| a.sort.cmp(&b.sort).then_with(|| classify::normalize_for_search(&a.name).cmp(&classify::normalize_for_search(&b.name))));
    for (i, c) in out.iter_mut().enumerate() {
        if c.sort == 10_000 {
            c.sort = 10_000 + i as i64;
        }
    }
    let mut out = tree_order(out);
    // Totales con subcarpetas.
    let parents: HashMap<i64, Option<i64>> = out.iter().map(|c| (c.id, c.parent_id)).collect();
    let mut totals: HashMap<i64, i64> = HashMap::new();
    for c in &out {
        let mut p = Some(c.id);
        while let Some(id) = p {
            *totals.entry(id).or_default() += c.own_count;
            p = parents.get(&id).copied().flatten();
        }
    }
    for c in &mut out {
        c.count = totals.get(&c.id).copied().unwrap_or(0);
    }
    Ok(out)
}

/// Recorre el árbol en profundidad: padre, sus hijas (en orden), los hijos de cada hija… Las carpetas
/// cuyo padre no está en la lista se tratan como principales (nunca se pierde ninguna).
pub fn tree_order(sorted: Vec<CategoryDto>) -> Vec<CategoryDto> {
    let ids: std::collections::HashSet<i64> = sorted.iter().map(|c| c.id).collect();
    let mut kids: HashMap<Option<i64>, Vec<CategoryDto>> = HashMap::new();
    for c in sorted {
        let key = c.parent_id.filter(|p| ids.contains(p));
        kids.entry(key).or_default().push(c);
    }
    let mut out = Vec::with_capacity(ids.len());
    fn walk(parent: Option<i64>, kids: &mut HashMap<Option<i64>, Vec<CategoryDto>>, out: &mut Vec<CategoryDto>, depth: i64) {
        let Some(list) = kids.remove(&parent) else { return };
        for mut c in list {
            let id = c.id;
            c.depth = depth;
            if depth == 0 {
                c.parent_id = None;
            }
            out.push(c);
            walk(Some(id), kids, out, depth + 1);
        }
    }
    walk(None, &mut kids, &mut out, 0);
    out
}

#[tauri::command]
pub async fn folders_list(st: State<'_, AppState>) -> R<Vec<CategoryDto>> {
    let lib = lib_of(&st);
    blocking(move || categories(&lib)).await
}

/// Carpeta donde crear algo: la indicada o la raíz (si solo hay una).
fn parent_dir(lib: &Library, parent: Option<i64>, section: Option<&str>) -> R<PathBuf> {
    if let Some(p) = parent {
        return lib.folder_path(p);
    }
    let roots = lib.list_roots()?;
    let base = roots.iter().find(|r| r.created).or(if roots.len() == 1 { roots.first() } else { None });
    match base {
        None if roots.is_empty() => Err(Error::Invalid("Primero añade una carpeta a Krea (Ajustes › Carpetas o arrastra una carpeta a la ventana).".into())),
        None => Err(Error::Invalid("Elige primero en qué carpeta: clic derecho sobre una carpeta › Crear subcarpeta.".into())),
        Some(r) => {
            let root = PathBuf::from(&r.path);
            // En la sección 3D, las carpetas nuevas van dentro de «Modelos 3D» si existe.
            if section == Some("3d") {
                for name in ["Modelos 3D", "3D"] {
                    let p = root.join(name);
                    if p.is_dir() {
                        return Ok(p);
                    }
                }
            }
            Ok(root)
        }
    }
}

#[tauri::command]
pub async fn folder_create(st: State<'_, AppState>, parent_id: Option<i64>, name: String, section: Option<String>) -> R<i64> {
    let lib = lib_of(&st);
    blocking(move || {
        let dir = parent_dir(&lib, parent_id, section.as_deref())?;
        let created = lib.create_folder(&dir, name.trim())?;
        let key = krea_core::paths::abs_key(&created);
        categories(&lib)?
            .into_iter()
            .find(|c| krea_core::paths::abs_key(Path::new(&c.path)) == key)
            .map(|c| c.id)
            .ok_or_else(|| Error::Invalid("La carpeta se creó, pero no aparece todavía.".into()))
    })
    .await
}

#[tauri::command]
pub async fn folder_rename(st: State<'_, AppState>, id: i64, name: String) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || {
        if categories(&lib)?.iter().any(|c| c.id == id && c.is_root) {
            return Err(Error::Invalid(
                "Esta es una carpeta que añadiste a Krea. Para cambiarle el nombre, quítala de Krea, renómbrala en el Explorador y vuelve a añadirla (no se pierde nada).".into(),
            ));
        }
        let p = lib.folder_path(id)?;
        lib.rename_path(&p, name.trim()).map(|_| ())
    })
    .await
}

#[tauri::command]
pub async fn folder_trash(st: State<'_, AppState>, id: i64) -> R<OpReport> {
    let lib = lib_of(&st);
    blocking(move || {
        let p = lib.folder_path(id)?;
        lib.trash_paths(&[p])
    })
    .await
}

#[tauri::command]
pub async fn folder_style(st: State<'_, AppState>, id: i64, color: Option<String>, chroma: Option<bool>) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || lib.set_folder_style(id, color, chroma)).await
}

/// Reordenar en el árbol; si cambia de carpeta padre, se mueve de verdad en el disco.
#[tauri::command]
pub async fn folder_reorder(app: AppHandle, st: State<'_, AppState>, id: i64, parent_id: Option<i64>, before_id: Option<i64>) -> R<OpReport> {
    let lib = lib_of(&st);
    blocking(move || {
        let cats = categories(&lib)?;
        let me = cats.iter().find(|c| c.id == id).ok_or_else(|| Error::Invalid("Esa carpeta ya no existe.".into()))?;
        let mut report = OpReport::default();
        if me.is_root && parent_id.is_some() {
            return Err(Error::Invalid("Las carpetas que añadiste a Krea se quedan donde están en tu PC: solo se pueden ordenar.".into()));
        }
        if me.parent_id != parent_id {
            let src = lib.folder_path(id)?;
            let dest = parent_dir(&lib, parent_id, None)?;
            let cancel = AtomicBool::new(false);
            report = lib.transfer(&[src], &dest, Mode::Move, OnConflict::Ask, &|p| emit_progress(&app, "folder", p), &cancel)?;
            if !report.failed.is_empty() {
                return Ok(report);
            }
        }
        // Nuevo orden de las hermanas.
        let cats = categories(&lib)?;
        let mut siblings: Vec<i64> = cats.iter().filter(|c| c.parent_id == parent_id && c.id != id).map(|c| c.id).collect();
        let me_now = cats.iter().find(|c| c.path.ends_with(&me.name) && c.parent_id == parent_id).map(|c| c.id).unwrap_or(id);
        let pos = before_id.and_then(|b| siblings.iter().position(|x| *x == b)).unwrap_or(siblings.len());
        siblings.insert(pos, me_now);
        lib.reorder_folders(&siblings)?;
        Ok(report)
    })
    .await
}

// ------------------------------------------------------------------ archivos

fn emit_progress(app: &AppHandle, job: &str, p: Progress) {
    let _ = app.emit("krea://op-progress", serde_json::json!({ "job": job, "progress": p }));
}

fn dest_of(lib: &Library, folder_id: Option<i64>, dest_path: Option<String>) -> R<PathBuf> {
    match (folder_id, dest_path) {
        (_, Some(p)) => Ok(PathBuf::from(p)),
        (Some(f), None) => lib.folder_path(f),
        (None, None) => parent_dir(lib, None, None),
    }
}

#[tauri::command]
pub async fn fs_plan(st: State<'_, AppState>, paths: Vec<String>, folder_id: Option<i64>, dest_path: Option<String>) -> R<Vec<krea_core::ops::Conflict>> {
    let lib = lib_of(&st);
    blocking(move || {
        let dest = dest_of(&lib, folder_id, dest_path)?;
        lib.plan_transfer(&paths.iter().map(PathBuf::from).collect::<Vec<_>>(), &dest)
    })
    .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn fs_transfer(
    app: AppHandle,
    st: State<'_, AppState>,
    paths: Vec<String>,
    folder_id: Option<i64>,
    dest_path: Option<String>,
    mode: Mode,
    on_conflict: OnConflict,
    job: String,
) -> R<OpReport> {
    let lib = lib_of(&st);
    let cancel = Arc::new(AtomicBool::new(false));
    st.jobs.lock().insert(job.clone(), cancel.clone());
    let app2 = app.clone();
    let job2 = job.clone();
    let r = blocking(move || {
        let dest = dest_of(&lib, folder_id, dest_path)?;
        let srcs: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        lib.transfer(&srcs, &dest, mode, on_conflict, &|p| emit_progress(&app2, &job2, p), &cancel)
    })
    .await;
    st.jobs.lock().remove(&job);
    r
}

#[tauri::command]
pub fn fs_cancel(st: State<'_, AppState>, job: String) -> bool {
    match st.jobs.lock().get(&job) {
        Some(f) => {
            f.store(true, Ordering::Relaxed);
            true
        }
        None => false,
    }
}

#[tauri::command]
pub async fn fs_trash(st: State<'_, AppState>, ids: Vec<i64>, paths: Vec<String>) -> R<OpReport> {
    let lib = lib_of(&st);
    blocking(move || {
        let mut list: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        for id in ids {
            if let Ok(p) = lib.asset_path(id) {
                list.push(p);
            }
        }
        lib.trash_paths(&list)
    })
    .await
}

#[tauri::command]
pub async fn fs_undo(st: State<'_, AppState>, group: Option<i64>) -> R<OpReport> {
    let lib = lib_of(&st);
    blocking(move || lib.undo(group)).await
}

#[tauri::command]
pub async fn fs_history(st: State<'_, AppState>) -> R<Vec<OpGroupInfo>> {
    let lib = lib_of(&st);
    blocking(move || lib.op_history(50)).await
}

#[tauri::command]
pub async fn assets_paths(st: State<'_, AppState>, ids: Vec<i64>) -> R<Vec<String>> {
    let lib = lib_of(&st);
    blocking(move || Ok(ids.iter().filter_map(|id| lib.asset_path(*id).ok()).map(|p| p.display().to_string()).collect())).await
}

// ------------------------------------------------------------------ etiquetas y colecciones

#[derive(Serialize)]
pub struct TagDto {
    name: String,
    count: i64,
}

#[tauri::command]
pub async fn tags_list(st: State<'_, AppState>) -> R<Vec<TagDto>> {
    let lib = lib_of(&st);
    blocking(move || Ok(lib.tags()?.into_iter().filter(|t| t.count > 0).map(|t| TagDto { name: t.name, count: t.count }).collect())).await
}

fn tag_id_by_name(lib: &Library, name: &str) -> R<i64> {
    lib.tags()?.into_iter().find(|t| t.name.eq_ignore_ascii_case(name)).map(|t| t.id).ok_or_else(|| Error::Invalid("Esa etiqueta ya no existe.".into()))
}

#[tauri::command]
pub async fn tag_rename(st: State<'_, AppState>, old_name: String, new_name: String) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || lib.rename_tag(tag_id_by_name(&lib, &old_name)?, &new_name)).await
}

#[tauri::command]
pub async fn tag_remove(st: State<'_, AppState>, name: String) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || lib.delete_tag(tag_id_by_name(&lib, &name)?)).await
}

#[tauri::command]
pub async fn collections_list(st: State<'_, AppState>) -> R<Vec<CollectionInfo>> {
    let lib = lib_of(&st);
    blocking(move || lib.collections()).await
}

#[tauri::command]
pub async fn collection_create(st: State<'_, AppState>, name: String, ids: Vec<i64>) -> R<i64> {
    let lib = lib_of(&st);
    blocking(move || {
        let id = lib.create_collection(&name)?;
        if !ids.is_empty() {
            lib.collection_add(id, &ids)?;
        }
        Ok(id)
    })
    .await
}

#[tauri::command]
pub fn collection_rename(st: State<'_, AppState>, id: i64, name: String) -> R<()> {
    st.lib.rename_collection(id, &name)
}

#[tauri::command]
pub fn collection_remove(st: State<'_, AppState>, id: i64) -> R<()> {
    st.lib.delete_collection(id)
}

#[tauri::command]
pub async fn collection_add(st: State<'_, AppState>, id: i64, ids: Vec<i64>) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || lib.collection_add(id, &ids)).await
}

#[tauri::command]
pub async fn collection_remove_items(st: State<'_, AppState>, id: i64, ids: Vec<i64>) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || lib.collection_remove(id, &ids)).await
}

// ------------------------------------------------------------------ raíces y sincronización

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootDto {
    id: i64,
    path: String,
    name: String,
    import_new: bool,
    available: bool,
    watching: bool,
    watch: bool,
    files: i64,
    folder_id: Option<i64>,
}

#[tauri::command]
pub async fn roots_list(st: State<'_, AppState>) -> R<Vec<RootDto>> {
    let lib = lib_of(&st);
    let sync = st.sync.clone();
    blocking(move || {
        Ok(lib
            .list_roots()?
            .into_iter()
            .map(|r| RootDto {
                watching: sync.is_watching(r.id),
                id: r.id,
                path: r.path,
                name: r.name,
                import_new: true,
                available: r.available,
                watch: r.watch,
                files: r.files,
                folder_id: r.folder_id,
            })
            .collect())
    })
    .await
}

fn after_roots_change(app: &AppHandle) {
    let st = app.state::<AppState>();
    st.sync.refresh();
    let app = app.clone();
    std::thread::spawn(move || run_sync(&app, "auto"));
}

#[tauri::command]
pub async fn root_add(app: AppHandle, st: State<'_, AppState>, path: String) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || lib.add_root(Path::new(&path)).map(|_| ())).await?;
    after_roots_change(&app);
    Ok(())
}

#[tauri::command]
pub async fn root_create(app: AppHandle, st: State<'_, AppState>, parent: String, name: String, with_folders: bool) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || lib.create_library(Path::new(&parent), &name, with_folders).map(|_| ())).await?;
    after_roots_change(&app);
    Ok(())
}

#[tauri::command]
pub async fn root_remove(app: AppHandle, st: State<'_, AppState>, id: i64) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || lib.remove_root(id)).await?;
    app.state::<AppState>().sync.refresh();
    Ok(())
}

#[tauri::command]
pub fn root_set_watch(st: State<'_, AppState>, id: i64, on: bool) -> R<()> {
    st.lib.set_root_watch(id, on)?;
    st.sync.set_enabled(false);
    st.sync.set_enabled(st.lib.get_setting("sync.enabled")?.as_deref() != Some("0"));
    Ok(())
}

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    kind: String,
    scanned_roots: usize,
    unavailable_roots: Vec<String>,
    moved: usize,
    renamed: usize,
    added: usize,
    missing: usize,
    reappeared: usize,
    folder_updates: usize,
    errors: Vec<String>,
    millis: u128,
}

/// Revisa todas las raíces (escaneo incremental por fecha y tamaño) y avisa a la interfaz.
pub fn run_sync(app: &AppHandle, kind: &str) -> SyncSummary {
    let st = app.state::<AppState>();
    if st.syncing.swap(true, Ordering::SeqCst) {
        return SyncSummary { kind: kind.into(), ..Default::default() };
    }
    let _ = app.emit("krea://sync-state", serde_json::json!({ "running": true }));
    let mut sum = SyncSummary { kind: kind.into(), ..Default::default() };
    for r in st.lib.roots() {
        let app2 = app.clone();
        match krea_core::scan::scan_root(&st.lib, &r, &move |d, t| {
            if t > 2000 && (d % 2000 == 0 || d == t) {
                let _ = app2.emit("krea://scan-progress", serde_json::json!({ "root": r.id, "done": d, "total": t }));
            }
        }) {
            Ok(rep) if rep.available => {
                sum.scanned_roots += 1;
                sum.added += rep.added;
                sum.moved += rep.moved;
                sum.missing += rep.gone;
                sum.errors.extend(rep.errors.into_iter().take(5));
                sum.millis += rep.millis;
            }
            Ok(_) => sum.unavailable_roots.push(r.path.display().to_string()),
            Err(e) => sum.errors.push(e.to_string()),
        }
    }
    st.syncing.store(false, Ordering::SeqCst);
    let _ = app.emit("krea://sync-state", serde_json::json!({ "running": false }));
    let _ = app.emit("krea://sync-result", &sum);
    sum
}

#[tauri::command]
pub async fn sync_run(app: AppHandle) -> R<SyncSummary> {
    let app2 = app.clone();
    blocking(move || Ok(run_sync(&app2, "manual"))).await
}

#[tauri::command]
pub fn sync_set_enabled(st: State<'_, AppState>, on: bool) -> R<()> {
    st.lib.set_setting("sync.enabled", if on { "1" } else { "0" })?;
    st.sync.set_enabled(on);
    Ok(())
}

// ------------------------------------------------------------------ medios

#[tauri::command]
pub async fn media_waveform(st: State<'_, AppState>, id: i64) -> R<Option<Vec<f32>>> {
    let lib = lib_of(&st);
    let tools = st.worker.tools();
    blocking(move || {
        let d = lib.detail(id)?;
        let cache = lib.waveform_path(id, d.thumb_rev);
        if let Ok(s) = std::fs::read_to_string(&cache) {
            if let Ok(v) = serde_json::from_str(&s) {
                return Ok(Some(v));
            }
        }
        let peaks = krea_core::media::waveform(&tools, Path::new(&d.path), 1000, &AtomicBool::new(false))?;
        let json = serde_json::to_string(&peaks).unwrap_or_default();
        let _ = krea_core::media::write_atomic(&cache, |tmp| std::fs::write(tmp, &json).map_err(|e| Error::io("Guardar", tmp, e)));
        Ok(Some(peaks))
    })
    .await
}

#[tauri::command]
pub fn media_prioritize(st: State<'_, AppState>, ids: Vec<i64>) {
    st.worker.prioritize(&ids);
}

#[tauri::command]
pub fn media_retry(st: State<'_, AppState>) {
    st.worker.retry_failed();
}

#[tauri::command]
pub async fn media_make_proxy(app: AppHandle, st: State<'_, AppState>, id: i64) -> R<()> {
    let lib = lib_of(&st);
    let tools = st.worker.tools();
    let job = format!("proxy-{id}");
    let cancel = Arc::new(AtomicBool::new(false));
    st.jobs.lock().insert(job.clone(), cancel.clone());
    let r = blocking(move || {
        let d = lib.detail(id)?;
        let audio_only = d.row.kind == "audio";
        let alpha = d.row.has_alpha && !audio_only;
        let dest = lib.proxy_path(id, d.thumb_rev, alpha);
        if dest.is_file() {
            return Ok(());
        }
        krea_core::media::make_proxy(
            &tools,
            Path::new(&d.path),
            &dest,
            d.row.duration,
            alpha,
            audio_only,
            &|f| {
                let _ = app.emit("krea://proxy-progress", serde_json::json!({ "id": id, "fraction": f }));
            },
            &cancel,
        )
    })
    .await;
    st.jobs.lock().remove(&job);
    r
}

#[tauri::command]
pub fn media_cancel_proxy(st: State<'_, AppState>, id: i64) {
    if let Some(f) = st.jobs.lock().get(&format!("proxy-{id}")) {
        f.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub async fn media_save_thumbnail(st: State<'_, AppState>, id: i64, data_url: String) -> R<()> {
    let lib = lib_of(&st);
    blocking(move || {
        use base64::Engine;
        let b64 = data_url.split_once(',').map(|x| x.1).unwrap_or(&data_url);
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| Error::Invalid(e.to_string()))?;
        if bytes.len() > 8 * 1024 * 1024 {
            return Err(Error::Invalid("Miniatura demasiado grande.".into()));
        }
        lib.save_thumbnail_png(id, &bytes)
    })
    .await
}

// ------------------------------------------------------------------ abrir, mostrar, arrastrar

#[tauri::command]
pub async fn files_open(app: AppHandle, st: State<'_, AppState>, id: i64) -> R<()> {
    let p = st.lib.asset_path(id)?;
    if !p.is_file() {
        return Err(Error::NotFound(p));
    }
    st.lib.mark_used(&[id])?;
    app.opener().open_path(p.display().to_string(), None::<&str>).map_err(|e| Error::Invalid(format!("No se pudo abrir: {e}")))
}

#[tauri::command]
pub async fn files_reveal(app: AppHandle, st: State<'_, AppState>, id: Option<i64>, path: Option<String>) -> R<()> {
    let p = match (id, path) {
        (Some(i), _) => st.lib.asset_path(i)?,
        (None, Some(p)) => PathBuf::from(p),
        _ => return Err(Error::Invalid("Nada que mostrar.".into())),
    };
    app.opener().reveal_item_in_dir(&p).map_err(|e| Error::Invalid(format!("No se pudo abrir el Explorador: {e}")))
}

#[derive(Serialize)]
pub struct Unavailable {
    id: i64,
    name: String,
    reason: String,
}

#[derive(Serialize)]
pub struct DragCheck {
    files: Vec<String>,
    unavailable: Vec<Unavailable>,
}

/// Rutas reales para arrastrar a Premiere, DaVinci, el Explorador… (con dependencias de modelos 3D).
#[tauri::command]
pub async fn files_drag_check(st: State<'_, AppState>, ids: Vec<i64>, with_dependencies: bool, mark_used: Option<bool>) -> R<DragCheck> {
    let lib = lib_of(&st);
    blocking(move || {
        let mut out = DragCheck { files: Vec::new(), unavailable: Vec::new() };
        for id in &ids {
            let p = match lib.asset_path(*id) {
                Ok(p) => p,
                Err(_) => continue,
            };
            if !p.is_file() {
                out.unavailable.push(Unavailable { id: *id, name: p.file_name().unwrap_or_default().to_string_lossy().into(), reason: "No está en el disco".into() });
                continue;
            }
            out.files.push(p.display().to_string());
            if with_dependencies {
                for f in dependencies(&p).files.into_iter().filter(|f| f.exists) {
                    if !out.files.contains(&f.path) {
                        out.files.push(f.path);
                    }
                }
            }
        }
        // Solo cuenta como «usado» cuando de verdad se arrastra (no al comprobar desde la vista previa).
        if mark_used == Some(true) {
            let _ = lib.mark_used(&ids);
        }
        Ok(out)
    })
    .await
}

#[derive(Serialize, Deserialize, Clone)]
pub struct DepFile {
    rel: String,
    path: String,
    exists: bool,
}

#[derive(Serialize)]
pub struct DependencyInfo {
    main: String,
    files: Vec<DepFile>,
    outside: Vec<String>,
    note: Option<String>,
}

/// Archivos que necesita un modelo 3D (.bin y texturas de un .gltf; .mtl y mapas de un .obj).
/// Portado de `model-deps.ts` de Krea 1.5: solo se aceptan rutas dentro de la carpeta del modelo.
fn dependencies(model: &Path) -> DependencyInfo {
    let base = model.parent().unwrap_or(Path::new("")).to_path_buf();
    let ext = model.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut refs: Vec<String> = Vec::new();
    let mut note = None;
    let decode = |u: &str| percent_encoding::percent_decode_str(u).decode_utf8_lossy().into_owned();
    match ext.as_str() {
        "gltf" => {
            if let Ok(v) = std::fs::read(model).map(|b| serde_json::from_slice::<Value>(&b).unwrap_or(Value::Null)) {
                for key in ["buffers", "images"] {
                    for item in v[key].as_array().cloned().unwrap_or_default() {
                        if let Some(u) = item["uri"].as_str().filter(|u| !u.starts_with("data:")) {
                            refs.push(decode(u));
                        }
                    }
                }
            }
        }
        "obj" => {
            let text = std::fs::read_to_string(model).unwrap_or_default();
            for line in text.lines() {
                if let Some(m) = line.trim().strip_prefix("mtllib ") {
                    let m = m.trim().to_string();
                    refs.push(m.clone());
                    let mtl_text = std::fs::read_to_string(base.join(&m)).unwrap_or_default();
                    let mtl_dir = PathBuf::from(&m).parent().map(|p| p.to_path_buf()).unwrap_or_default();
                    for l in mtl_text.lines() {
                        let l = l.trim();
                        let lower = l.to_lowercase();
                        if lower.starts_with("map_") || lower.starts_with("bump ") || lower.starts_with("norm ") || lower.starts_with("disp ") || lower.starts_with("decal ") || lower.starts_with("refl ") {
                            if let Some(file) = l.split_whitespace().last() {
                                refs.push(mtl_dir.join(file.replace('\\', "/")).display().to_string());
                            }
                        }
                    }
                }
            }
        }
        "glb" => note = Some("Los .glb suelen llevar todo incrustado (geometría y texturas) en un solo archivo.".into()),
        "stl" | "ply" => {}
        _ => note = Some("Krea no analiza las dependencias de este formato. Si el modelo usa texturas externas, usa «Mostrar en carpeta».".into()),
    }
    let mut out = DependencyInfo { main: model.display().to_string(), files: Vec::new(), outside: Vec::new(), note };
    let canon_base = std::fs::canonicalize(&base).unwrap_or(base.clone());
    for r in refs {
        let clean = r.replace('\\', "/").trim_start_matches("./").to_string();
        if clean.is_empty() || clean.contains(':') || clean.starts_with('/') || clean.split('/').any(|s| s == "..") {
            out.outside.push(r);
            continue;
        }
        let full = base.join(&clean);
        if out.files.iter().any(|f| f.rel.eq_ignore_ascii_case(&clean)) {
            continue;
        }
        let exists = full.is_file() && std::fs::canonicalize(&full).map(|c| c.starts_with(&canon_base)).unwrap_or(false);
        out.files.push(DepFile { rel: clean, path: full.display().to_string(), exists });
    }
    out
}

#[tauri::command]
pub async fn files_dependencies(st: State<'_, AppState>, id: i64) -> R<Option<DependencyInfo>> {
    let lib = lib_of(&st);
    blocking(move || Ok(Some(dependencies(&lib.asset_path(id)?)))).await
}

/// Copia recursos a otra carpeta (fuera o dentro de la biblioteca); nunca sobrescribe.
#[tauri::command]
pub async fn files_export(app: AppHandle, st: State<'_, AppState>, ids: Vec<i64>, dest: String) -> R<OpReport> {
    let lib = lib_of(&st);
    blocking(move || {
        let srcs: Vec<PathBuf> = ids.iter().filter_map(|id| lib.asset_path(*id).ok()).collect();
        lib.transfer(&srcs, Path::new(&dest), Mode::Copy, OnConflict::Rename, &|p| emit_progress(&app, "export", p), &AtomicBool::new(false))
    })
    .await
}

#[tauri::command]
pub async fn files_export_with_deps(app: AppHandle, st: State<'_, AppState>, id: i64, dest: String) -> R<Value> {
    let lib = lib_of(&st);
    blocking(move || {
        let main = lib.asset_path(id)?;
        let deps = dependencies(&main);
        let stem = main.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let folder = krea_core::paths::free_name(Path::new(&dest), &stem);
        std::fs::create_dir_all(&folder).map_err(|e| Error::io("Crear la carpeta", &folder, e))?;
        let mut copied = vec![main.display().to_string()];
        let mut failed = Vec::new();
        let nope = AtomicBool::new(false);
        lib.transfer(&[main.clone()], &folder, Mode::Copy, OnConflict::Rename, &|p| emit_progress(&app, "export", p), &nope)?;
        for f in deps.files {
            if !f.exists {
                failed.push(serde_json::json!({ "path": f.path }));
                continue;
            }
            let target_dir = folder.join(Path::new(&f.rel).parent().unwrap_or(Path::new("")));
            let _ = std::fs::create_dir_all(&target_dir);
            match lib.transfer(&[PathBuf::from(&f.path)], &target_dir, Mode::Copy, OnConflict::Skip, &|_| {}, &nope) {
                Ok(r) if r.failed.is_empty() => copied.push(f.path),
                _ => failed.push(serde_json::json!({ "path": f.path })),
            }
        }
        Ok(serde_json::json!({ "folder": folder.display().to_string(), "copied": copied, "failed": failed }))
    })
    .await
}

#[tauri::command]
pub async fn files_check_missing(app: AppHandle, st: State<'_, AppState>) -> R<i64> {
    let lib = lib_of(&st);
    let app2 = app.clone();
    blocking(move || {
        run_sync(&app2, "manual");
        lib.check_missing()
    })
    .await
}

// ------------------------------------------------------------------ caché y herramientas

fn dir_size(p: &Path) -> u64 {
    walkdir_size(p)
}

fn walkdir_size(p: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![p.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => stack.push(e.path()),
                Ok(_) => total += e.metadata().map(|m| m.len()).unwrap_or(0),
                Err(_) => {}
            }
        }
    }
    total
}

#[tauri::command]
pub async fn cache_info(st: State<'_, AppState>) -> R<Value> {
    let c = st.cache_dir.clone();
    blocking(move || {
        Ok(serde_json::json!({
            "thumbs": dir_size(&c.join("thumbs")),
            "waveforms": dir_size(&c.join("waveforms")),
            "proxies": dir_size(&c.join("proxies")),
            "dir": c.display().to_string(),
        }))
    })
    .await
}

#[tauri::command]
pub async fn cache_clear(st: State<'_, AppState>, kind: String) -> R<Value> {
    let lib = lib_of(&st);
    let c = st.cache_dir.clone();
    let worker = st.worker.clone();
    let sub = match kind.as_str() {
        "thumbs" => "thumbs",
        "waveforms" => "waveforms",
        "proxies" => "proxies",
        _ => return Err(Error::Invalid("Tipo de caché desconocido.".into())),
    };
    let _ = std::fs::remove_dir_all(c.join(sub));
    if sub == "thumbs" {
        lib.reanalyze_thumbs()?;
        worker.retry_failed();
    }
    cache_info(st).await
}

#[tauri::command]
pub fn tools_set(st: State<'_, AppState>, kind: String, path: String) -> R<()> {
    let key = match kind.as_str() {
        "ffmpeg" => "tools.ffmpeg",
        "ffprobe" => "tools.ffprobe",
        _ => return Err(Error::Invalid("Herramienta desconocida.".into())),
    };
    st.lib.set_setting(key, &path)?;
    let _ = find_tools(&st.lib);
    Ok(())
}

// ------------------------------------------------------------------ migración desde Krea 1.x

#[tauri::command]
pub fn legacy_find(st: State<'_, AppState>) -> Option<String> {
    krea_core::legacy::find_legacy_db(&st.roaming_dir).map(|p| p.display().to_string())
}

#[tauri::command]
pub async fn legacy_inspect(st: State<'_, AppState>, path: String) -> R<krea_core::legacy::LegacySummary> {
    let lib = lib_of(&st);
    blocking(move || lib.legacy_inspect(Path::new(&path))).await
}

#[tauri::command]
pub async fn legacy_import(st: State<'_, AppState>, path: String) -> R<usize> {
    let lib = lib_of(&st);
    blocking(move || lib.legacy_import(Path::new(&path))).await
}

#[tauri::command]
pub async fn legacy_plan(st: State<'_, AppState>, path: String, root_id: i64) -> R<krea_core::legacy::OrganizePlan> {
    let lib = lib_of(&st);
    blocking(move || lib.legacy_plan(Path::new(&path), root_id)).await
}

#[tauri::command]
pub async fn legacy_organize(app: AppHandle, st: State<'_, AppState>, path: String, root_id: i64, mode: Mode, job: String) -> R<OpReport> {
    let lib = lib_of(&st);
    let cancel = Arc::new(AtomicBool::new(false));
    st.jobs.lock().insert(job.clone(), cancel.clone());
    let job2 = job.clone();
    let r = blocking(move || {
        let plan = lib.legacy_plan(Path::new(&path), root_id)?;
        lib.legacy_organize(&plan, mode, OnConflict::Rename, &|p| emit_progress(&app, &job2, p), &cancel)
    })
    .await;
    st.jobs.lock().remove(&job);
    r
}

#[tauri::command]
pub async fn duplicates_find(app: AppHandle, st: State<'_, AppState>) -> R<usize> {
    let lib = lib_of(&st);
    blocking(move || {
        lib.find_duplicates(&|d, t| {
            let _ = app.emit("krea://op-progress", serde_json::json!({ "job": "duplicates", "progress": { "itemsDone": d, "itemsTotal": t, "bytesDone": 0, "bytesTotal": 0 } }));
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cat(id: i64, name: &str, parent: Option<i64>, sort: i64) -> CategoryDto {
        CategoryDto {
            id,
            name: name.into(),
            color: String::new(),
            sort,
            parent_id: parent,
            depth: 0,
            own_count: 0,
            count: 0,
            section: "media",
            chroma: false,
            own_chroma: false,
            root_id: 1,
            path: String::new(),
            is_root: parent.is_none(),
        }
    }

    /// Carpetas del usuario: aparecen con su nombre como carpetas principales (aunque solo haya una y
    /// no tenga subcarpetas). La biblioteca creada por Krea muestra sus carpetas directamente.
    #[test]
    fn imported_folders_show_up_in_the_sidebar() {
        let base = std::env::temp_dir().join(format!("krea-cats-{}-{}", std::process::id(), krea_core::db::now_ms()));
        let shorts = base.join("Pack/Vertical_9x16_Shorts");
        std::fs::create_dir_all(&shorts).unwrap();
        std::fs::write(shorts.join("01_Lluvia.mp4"), b"v").unwrap();
        let (lib, _rx) = Library::open(&base.join("data"), &base.join("cache")).unwrap();
        let r = lib.add_root(&shorts).unwrap();
        krea_core::scan::scan_root(&lib, &r, &|_, _| {}).unwrap();
        let cats = categories(&lib).unwrap();
        assert_eq!(cats.len(), 1);
        assert_eq!(cats[0].name, "Vertical_9x16_Shorts");
        assert!(cats[0].is_root && cats[0].parent_id.is_none());
        assert_eq!(cats[0].count, 1);

        lib.create_library(&base, "Krea", true).unwrap();
        let cats = categories(&lib).unwrap();
        assert!(cats.iter().any(|c| c.name == "Green Screen" && c.parent_id.is_none()), "carpetas de la biblioteca de Krea arriba");
        assert!(!cats.iter().any(|c| c.name == "Krea"), "la carpeta «Krea» creada por Krea no se repite");
        assert!(cats.iter().any(|c| c.name == "Vertical_9x16_Shorts" && c.is_root));
        // Crear una carpeta sin elegir dónde: va a la biblioteca de Krea.
        let d = parent_dir(&lib, None, None).unwrap();
        assert_eq!(d, base.join("Krea"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn subfolders_go_right_under_their_parent() {
        // Ordenadas como antes (alfabético global): las subcarpetas de Música quedaban debajo de Sonidos.
        let flat = vec![
            cat(1, "Memes", None, 10_000),
            cat(2, "Música", None, 10_001),
            cat(5, "Nintendo", Some(2), 10_002),
            cat(6, "No Copyright", Some(2), 10_003),
            cat(3, "Sonidos", None, 10_004),
            cat(7, "Terror", Some(3), 10_005),
            cat(8, "Whoosh", Some(3), 10_006),
            cat(9, "Pack", Some(6), 10_007),
        ];
        let mut shuffled = flat.clone();
        shuffled.reverse();
        shuffled.sort_by(|a, b| a.sort.cmp(&b.sort));
        let names: Vec<(String, i64)> = tree_order(shuffled).into_iter().map(|c| (c.name, c.depth)).collect();
        assert_eq!(
            names,
            vec![
                ("Memes".into(), 0),
                ("Música".into(), 0),
                ("Nintendo".into(), 1),
                ("No Copyright".into(), 1),
                ("Pack".into(), 2),
                ("Sonidos".into(), 0),
                ("Terror".into(), 1),
                ("Whoosh".into(), 1),
            ]
        );
    }

    #[test]
    fn orphans_are_never_lost() {
        let list = vec![cat(4, "Suelta", Some(999), 1), cat(1, "A", None, 2)];
        let out = tree_order(list);
        assert_eq!(out.len(), 2);
        assert!(out.iter().all(|c| c.depth == 0));
    }
}
