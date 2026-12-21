//! Trabajador en segundo plano: metadatos y miniaturas. Pocos hilos (2 por defecto), primero lo
//! que se ve en pantalla, y cuando no hay trabajo los hilos duermen (CPU a cero en reposo).

use crate::classify::Kind;
use crate::error::Error;
use crate::library::{ChangeSet, Library};
use crate::media::{self, Tools};
use crate::paths;
use parking_lot::{Mutex, RwLock};
use rusqlite::{params, OptionalExtension};
use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

pub struct Worker {
    lib: Arc<Library>,
    tools: RwLock<Tools>,
    priority: Mutex<VecDeque<i64>>,
    in_progress: Mutex<HashSet<i64>>,
    paused: AtomicBool,
    stop: AtomicBool,
    /// Recursos que ya fallaron en esta sesión (no se reintentan en bucle).
    failed: Mutex<HashSet<i64>>,
}

struct Job {
    id: i64,
    root_id: i64,
    rel: String,
    kind: Kind,
    ext: String,
    meta_state: i64,
    thumb_state: i64,
    rev: i64,
    duration: Option<f64>,
    has_alpha: bool,
}

impl Worker {
    pub fn start(lib: Arc<Library>, tools: Tools, threads: usize) -> Arc<Worker> {
        let w = Arc::new(Worker {
            lib,
            tools: RwLock::new(tools),
            priority: Mutex::new(VecDeque::new()),
            in_progress: Mutex::new(HashSet::new()),
            paused: AtomicBool::new(false),
            stop: AtomicBool::new(false),
            failed: Mutex::new(HashSet::new()),
        });
        for i in 0..threads.max(1) {
            let w2 = w.clone();
            std::thread::Builder::new().name(format!("krea-media-{i}")).spawn(move || w2.run()).expect("hilo de miniaturas");
        }
        w
    }

    pub fn tools(&self) -> Tools {
        self.tools.read().clone()
    }

    /// Lo visible en pantalla pasa delante.
    pub fn prioritize(&self, ids: &[i64]) {
        let mut q = self.priority.lock();
        q.clear();
        q.extend(ids.iter().copied().take(400));
        drop(q);
        self.lib.wake_worker();
    }

    pub fn set_paused(&self, p: bool) {
        self.paused.store(p, Ordering::Relaxed);
        if !p {
            self.lib.wake_worker();
        }
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
        self.lib.wake_worker();
    }

    /// Vuelve a intentar los que fallaron (por ejemplo, tras instalar FFmpeg).
    pub fn retry_failed(&self) {
        self.failed.lock().clear();
        let _ = self.lib.w.lock().execute("UPDATE assets SET meta_state = 0 WHERE meta_state = 2", []);
        let _ = self.lib.w.lock().execute("UPDATE assets SET thumb_state = 0 WHERE thumb_state = 4", []);
        self.lib.wake_worker();
    }

    fn run(self: Arc<Self>) {
        loop {
            if self.stop.load(Ordering::Relaxed) {
                return;
            }
            let seen = *self.lib.work.0.lock();
            let job = if self.paused.load(Ordering::Relaxed) { None } else { self.next_job() };
            match job {
                Some(j) => {
                    let id = j.id;
                    self.process(j);
                    self.in_progress.lock().remove(&id);
                }
                None => {
                    let (m, cv) = &self.lib.work;
                    let mut g = m.lock();
                    // Espera a que llegue trabajo (sin consumir CPU); revisa cada 60 s por si acaso.
                    if *g == seen {
                        cv.wait_for(&mut g, Duration::from_secs(60));
                    }
                }
            }
        }
    }

    fn load(&self, c: &rusqlite::Connection, id: i64) -> Option<Job> {
        c.query_row(
            "SELECT id, root_id, rel, kind, ext, meta_state, thumb_state, thumb_rev, duration, has_alpha FROM assets
             WHERE id = ? AND missing = 0 AND (meta_state = 0 OR thumb_state = 0)",
            [id],
            |r| {
                Ok(Job {
                    id: r.get(0)?,
                    root_id: r.get(1)?,
                    rel: r.get(2)?,
                    kind: Kind::parse(&r.get::<_, String>(3)?),
                    ext: r.get(4)?,
                    meta_state: r.get(5)?,
                    thumb_state: r.get(6)?,
                    rev: r.get(7)?,
                    duration: r.get(8)?,
                    has_alpha: r.get::<_, i64>(9)? != 0,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    fn next_job(&self) -> Option<Job> {
        let c = self.lib.r.lock();
        loop {
            let next = self.priority.lock().pop_front();
            let Some(id) = next else { break };
            if self.failed.lock().contains(&id) || !self.in_progress.lock().insert(id) {
                continue;
            }
            match self.load(&c, id) {
                Some(j) => return Some(j),
                None => {
                    self.in_progress.lock().remove(&id);
                }
            }
        }
        let ids: Vec<i64> = c
            .prepare_cached("SELECT id FROM assets WHERE missing = 0 AND (meta_state = 0 OR thumb_state = 0) ORDER BY id DESC LIMIT 64")
            .and_then(|mut st| st.query_map([], |r| r.get(0)).and_then(|rows| rows.collect()))
            .unwrap_or_default();
        for id in ids {
            if self.failed.lock().contains(&id) {
                continue;
            }
            if self.in_progress.lock().insert(id) {
                if let Some(j) = self.load(&c, id) {
                    return Some(j);
                }
                self.in_progress.lock().remove(&id);
            }
        }
        None
    }

    fn process(&self, j: Job) {
        let Ok(root) = self.lib.root(j.root_id) else { return };
        let path = paths::abs_of(&root.path, &j.rel);
        if !path.is_file() {
            self.failed.lock().insert(j.id);
            return; // el vigilante lo marcará como desaparecido
        }
        let tools = self.tools();
        let mut meta: Option<media::Probe> = None;
        let mut meta_err: Option<String> = None;
        let mut has_alpha = j.has_alpha;
        let mut duration = j.duration;

        if j.meta_state == 0 {
            match j.kind {
                Kind::Image => match media::image_info(&path) {
                    Some((w, h, a)) => {
                        has_alpha = a;
                        meta = Some(media::Probe { width: Some(w as i64), height: Some(h as i64), has_alpha: a, ..Default::default() });
                    }
                    None if tools.ffprobe.is_some() => match media::probe(&tools, &path) {
                        Ok(p) => {
                            has_alpha = p.has_alpha;
                            meta = Some(p);
                        }
                        Err(e) => meta_err = Some(e.to_string()),
                    },
                    None => meta = Some(media::Probe::default()),
                },
                Kind::Video | Kind::Audio => match media::probe(&tools, &path) {
                    Ok(p) => {
                        has_alpha = p.has_alpha;
                        duration = p.duration;
                        meta = Some(p);
                    }
                    Err(e) => meta_err = Some(e.to_string()),
                },
                _ => {}
            }
        }

        let mut thumb: Option<i64> = None; // nuevo thumb_state
        if j.thumb_state == 0 {
            let r = match j.kind {
                Kind::Image if j.ext == "svg" => Ok(3),
                Kind::Image => {
                    let lib = &self.lib;
                    media::image_thumbnail(&tools, &path, &|png| lib.thumb_path(j.id, j.rev, png)).map(|png| if png { 2 } else { 1 })
                }
                Kind::Video if meta_err.is_none() => {
                    media::video_thumbnail(&tools, &path, duration, has_alpha, &self.lib.thumb_path(j.id, j.rev, has_alpha)).map(|_| if has_alpha { 2 } else { 1 })
                }
                Kind::Video => Err(Error::Media(meta_err.clone().unwrap_or_default())),
                _ => Ok(3),
            };
            thumb = Some(match r {
                Ok(s) => s,
                Err(e) => {
                    log::debug!("miniatura de {}: {e}", path.display());
                    4
                }
            });
        }

        let c = self.lib.w.lock();
        // Si el archivo cambió mientras tanto (otra revisión), no se pisa nada.
        let rev_now: Option<i64> = c.query_row("SELECT thumb_rev FROM assets WHERE id = ?", [j.id], |r| r.get(0)).optional().ok().flatten();
        if rev_now != Some(j.rev) {
            return;
        }
        if let Some(p) = &meta {
            let _ = c.execute(
                "UPDATE assets SET meta_state = 1, meta_error = NULL, duration = ?, width = ?, height = ?, fps = ?, video_codec = ?, audio_codec = ?,
                 has_audio = ?, has_alpha = ? WHERE id = ?",
                params![p.duration, p.width, p.height, p.fps, p.video_codec, p.audio_codec, p.has_audio as i64, p.has_alpha as i64, j.id],
            );
        } else if let Some(e) = &meta_err {
            let _ = c.execute("UPDATE assets SET meta_state = 2, meta_error = ? WHERE id = ?", params![e, j.id]);
            self.failed.lock().insert(j.id);
        } else if j.meta_state == 0 {
            let _ = c.execute("UPDATE assets SET meta_state = 3 WHERE id = ?", [j.id]);
        }
        if let Some(t) = thumb {
            let _ = c.execute("UPDATE assets SET thumb_state = ? WHERE id = ?", params![t, j.id]);
            if t == 4 {
                self.failed.lock().insert(j.id);
            }
            // Borrar la miniatura de la revisión anterior.
            if j.rev > 0 {
                let _ = std::fs::remove_file(self.lib.thumb_path(j.id, j.rev - 1, false));
                let _ = std::fs::remove_file(self.lib.thumb_path(j.id, j.rev - 1, true));
            }
        }
        drop(c);
        let mut cs = ChangeSet::default();
        cs.assets.insert(j.id);
        self.lib.emit(cs);
    }
}

/// Borra de la caché las miniaturas de recursos que ya no existen. Se ejecuta de vez en cuando.
pub fn sweep_cache(lib: &Library) -> usize {
    let dir = lib.cache_dir.join("thumbs");
    let Ok(sub) = std::fs::read_dir(&dir) else { return 0 };
    let live: HashSet<(i64, i64)> = {
        let c = lib.r.lock();
        let mut st = match c.prepare("SELECT id, thumb_rev FROM assets") {
            Ok(s) => s,
            Err(_) => return 0,
        };
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map(|rows| rows.filter_map(|x| x.ok()).collect()).unwrap_or_default()
    };
    let mut removed = 0;
    for d in sub.flatten() {
        for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
            let name = f.file_name().to_string_lossy().into_owned();
            let stem = name.split('.').next().unwrap_or("");
            let mut it = stem.split('-');
            let (Some(a), Some(b)) = (it.next().and_then(|x| x.parse().ok()), it.next().and_then(|x| x.parse().ok())) else { continue };
            if !live.contains(&(a, b)) && std::fs::remove_file(f.path()).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}
