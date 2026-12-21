//! Aplicación de escritorio Krea 2 (Tauri 2). Une el núcleo en Rust (`krea-core`) con la interfaz.

mod ai;
mod backup;
mod commands;
mod import;
mod logger;
mod protocol;

use krea_core::media::Tools;
use krea_core::watch::SyncEngine;
use krea_core::worker::Worker;
use krea_core::{scan, Library};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager};

pub struct AppState {
    pub lib: Arc<Library>,
    pub sync: Arc<SyncEngine>,
    pub worker: Arc<Worker>,
    /// Trabajos cancelables (copias, importaciones, vistas previas).
    pub jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub documents_dir: PathBuf,
    pub roaming_dir: PathBuf,
    pub startup_notes: Mutex<Vec<String>>,
    pub syncing: AtomicBool,
}

/// FFmpeg y ffprobe: los que van junto a Krea.exe, los elegidos en Ajustes o los del sistema.
pub fn find_tools(lib: &Library) -> Tools {
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let custom = |key: &str| lib.get_setting(key).ok().flatten().map(PathBuf::from).filter(|p| p.is_file());
    let find = |name: &str, key: &str| -> Option<PathBuf> {
        if let Some(p) = custom(key) {
            return Some(p);
        }
        let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
        if let Some(d) = &exe_dir {
            let p = d.join(&file);
            if p.is_file() {
                return Some(p);
            }
        }
        std::env::var_os("PATH").and_then(|path| std::env::split_paths(&path).map(|d| d.join(&file)).find(|p| p.is_file()))
    };
    Tools { ffmpeg: find("ffmpeg", "tools.ffmpeg"), ffprobe: find("ffprobe", "tools.ffprobe") }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Una sola ventana de Krea: si se abre otra vez, se enfoca la existente.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_drag::init())
        .register_asynchronous_uri_scheme_protocol("krea", protocol::handle)
        .setup(|app| {
            let roaming = app.path().data_dir()?;
            let local = app.path().local_data_dir()?;
            let documents = app.path().document_dir().unwrap_or_else(|_| roaming.clone());
            let data_dir = roaming.join("Krea").join("v2");
            let cache_dir = local.join("Krea").join("cache2");
            logger::init(&local.join("Krea").join("logs"));
            log::info!("Krea {} iniciando", app.package_info().version);

            let (lib, changes) = Library::open(&data_dir, &cache_dir)?;
            let lib = Arc::new(lib);
            let mut notes = lib.recover_interrupted().unwrap_or_default();
            if let Some(n) = backup::auto_backup(&lib, &documents) {
                notes.push(n);
            }
            let tools = find_tools(&lib);
            let threads = std::thread::available_parallelism().map(|n| (n.get() / 4).clamp(1, 3)).unwrap_or(2);
            let worker = Worker::start(lib.clone(), tools, threads);
            let sync = SyncEngine::start(lib.clone());
            if lib.get_setting("sync.enabled").ok().flatten().as_deref() == Some("0") {
                sync.set_enabled(false);
            }

            app.manage(AppState {
                lib: lib.clone(),
                sync: sync.clone(),
                worker,
                jobs: Mutex::new(HashMap::new()),
                data_dir,
                cache_dir,
                documents_dir: documents,
                roaming_dir: roaming,
                startup_notes: Mutex::new(notes),
                syncing: AtomicBool::new(false),
            });

            // Cambios de la biblioteca → interfaz, agrupados cada ~150 ms.
            let handle = app.handle().clone();
            std::thread::Builder::new().name("krea-eventos".into()).spawn(move || forward_changes(handle, changes))?;

            // Revisión inicial (rápida: compara fecha y tamaño) y vigilancia en vivo.
            let handle = app.handle().clone();
            std::thread::Builder::new().name("krea-inicio".into()).spawn(move || {
                let st = handle.state::<AppState>();
                st.sync.refresh();
                commands::run_sync(&handle, "auto");
                maintenance_loop(handle);
            })?;

            // Si la interfaz tarda en avisar de que está lista, se muestra la ventana igual.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(4));
                if let Some(w) = handle.get_webview_window("main") {
                    let _ = w.show();
                }
            });
            Ok(())
        })
        .invoke_handler(commands::handler())
        .build(tauri::generate_context!())
        .expect("error al iniciar Krea")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let st = app.state::<AppState>();
                st.sync.stop();
                st.worker.stop();
                for flag in st.jobs.lock().values() {
                    flag.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            }
        });
}

fn forward_changes(app: tauri::AppHandle, rx: crossbeam_channel::Receiver<krea_core::Change>) {
    use krea_core::Change;
    while let Ok(first) = rx.recv() {
        let mut acc: Change = first;
        let deadline = std::time::Instant::now() + Duration::from_millis(150);
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(c) => {
                    acc.roots |= c.roots;
                    acc.tree.extend(c.tree);
                    acc.folders.extend(c.folders);
                    acc.assets.extend(c.assets);
                    acc.notices.extend(c.notices);
                }
                Err(_) => break,
            }
        }
        acc.tree.sort_unstable();
        acc.tree.dedup();
        acc.folders.sort_unstable();
        acc.folders.dedup();
        acc.assets.sort_unstable();
        acc.assets.dedup();
        let _ = app.emit("krea://change", &acc);
    }
}

/// Cada minuto: olvidar desaparecidos sin datos, reconectar discos y limpiar la caché de vez en cuando.
fn maintenance_loop(app: tauri::AppHandle) {
    let mut available: HashMap<i64, bool> = HashMap::new();
    let mut tick: u64 = 0;
    loop {
        std::thread::sleep(Duration::from_secs(60));
        tick += 1;
        let st = app.state::<AppState>();
        let _ = scan::purge(&st.lib);
        let mut reconnected = false;
        for r in st.lib.roots() {
            let now = r.path.is_dir();
            if let Some(before) = available.insert(r.id, now) {
                if now && !before {
                    reconnected = true;
                    st.sync.request_rescan(r.id);
                    st.lib.notify("ok", format!("«{}» vuelve a estar disponible.", r.path.display()));
                }
            }
        }
        if reconnected {
            st.sync.refresh();
        }
        if tick % 30 == 0 {
            let _ = krea_core::worker::sweep_cache(&st.lib);
        }
    }
}
