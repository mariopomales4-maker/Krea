//! Pruebas de integración del núcleo. Todas trabajan en carpetas temporales: nunca tocan
//! archivos personales.

use krea_core::ops::{Mode, OnConflict};
use krea_core::query::{AssetPatch, Query, Sort, View};
use krea_core::{scan, Library};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::{Duration, Instant};

struct Env {
    _dir: tempfile::TempDir,
    root: PathBuf,
    data: PathBuf,
    cache: PathBuf,
}

fn env() -> Env {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Krea");
    let data = dir.path().join("data");
    let cache = dir.path().join("cache");
    std::fs::create_dir_all(&root).unwrap();
    Env { root, data, cache, _dir: dir }
}

fn write(p: &Path, bytes: &[u8]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, bytes).unwrap();
}

fn open(e: &Env) -> Arc<Library> {
    let (lib, _rx) = Library::open(&e.data, &e.cache).unwrap();
    Arc::new(lib)
}

fn q_all() -> Query {
    Query { sort: Sort::Name, ..Default::default() }
}

fn find(lib: &Library, text: &str) -> Vec<String> {
    let q = Query { text: text.into(), ..q_all() };
    lib.page(&q, 0, 100).unwrap().into_iter().map(|r| r.file_name).collect()
}

fn id_of(lib: &Library, file: &str) -> i64 {
    let q = Query { text: krea_core::classify::display_name(file), ..q_all() };
    lib.page(&q, 0, 100).unwrap().into_iter().find(|r| r.file_name == file).unwrap_or_else(|| panic!("no está {file}")).id
}

#[test]
fn scan_query_and_search() {
    let e = env();
    write(&e.root.join("Green Screens/Explosión grande.mp4"), b"video");
    write(&e.root.join("Green Screens/creeper_explota.mov"), b"video2");
    write(&e.root.join("PNG/Explosion.png"), b"png");
    write(&e.root.join("Sounds/Whoosh rapido.wav"), b"wav");
    write(&e.root.join("Music/Épica/Batalla.mp3"), b"mp3");
    write(&e.root.join("3D/cubo.glb"), b"glb");
    write(&e.root.join("PNG/Thumbs.db"), b"basura");
    write(&e.root.join(".oculta/x.png"), b"oculto");
    let lib = open(&e);
    let root = lib.add_root(&e.root).unwrap();
    let rep = scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    assert_eq!(rep.added, 6, "{rep:?}");
    assert_eq!(lib.count(&q_all()).unwrap(), 6);

    // Búsqueda sin tildes, por prefijo y por carpeta.
    assert_eq!(find(&lib, "explosion").len(), 2);
    // Por prefijo: «explo» también encuentra «explota».
    // Orden por nombre sin distinguir mayúsculas (igual en Windows y Linux).
    assert_eq!(find(&lib, "EXPLO"), vec!["creeper_explota.mov".to_string(), "Explosion.png".to_string(), "Explosión grande.mp4".to_string()]);
    assert_eq!(find(&lib, "epica batalla"), vec!["Batalla.mp3".to_string()]);
    assert_eq!(find(&lib, "creeper"), vec!["creeper_explota.mov".to_string()]);
    assert!(find(&lib, "green").len() >= 2, "la carpeta también cuenta en la búsqueda");

    // Filtro por tipo y por carpeta (con y sin subcarpetas).
    let videos = Query { kinds: vec!["video".into()], ..q_all() };
    assert_eq!(lib.count(&videos).unwrap(), 2);
    let folders = lib.folders().unwrap();
    let music = folders.iter().find(|f| f.rel == "Music").unwrap();
    assert_eq!(lib.count(&Query { folder_id: Some(music.id), ..q_all() }).unwrap(), 0);
    assert_eq!(lib.count(&Query { folder_id: Some(music.id), recursive: true, ..q_all() }).unwrap(), 1);

    // Paginación estable.
    let p1 = lib.page(&q_all(), 0, 4).unwrap();
    let p2 = lib.page(&q_all(), 4, 4).unwrap();
    assert_eq!(p1.len() + p2.len(), 6);
    assert!(p1.iter().all(|a| !p2.iter().any(|b| b.id == a.id)));

    // Un segundo escaneo sin cambios no toca nada.
    let rep2 = scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    assert_eq!((rep2.added, rep2.updated, rep2.moved, rep2.gone), (0, 0, 0, 0));
}

#[test]
fn moves_preserve_metadata_and_undo() {
    let e = env();
    write(&e.root.join("Green Screens/Explosion.png"), b"png-data");
    std::fs::create_dir_all(e.root.join("PNG")).unwrap();
    let lib = open(&e);
    let root = lib.add_root(&e.root).unwrap();
    scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    let id = id_of(&lib, "Explosion.png");
    lib.update_asset(&[id], &AssetPatch { favorite: Some(true), notes: Some("la buena".into()), ..Default::default() }).unwrap();
    lib.add_tags(&[id], &["fuego".into(), "minecraft".into()]).unwrap();

    // Mover dentro de Krea = mover en el disco.
    let src = e.root.join("Green Screens/Explosion.png");
    let rep = lib.transfer(&[src.clone()], &e.root.join("PNG"), Mode::Move, OnConflict::Ask, &|_| {}, &AtomicBool::new(false)).unwrap();
    assert_eq!(rep.done, 1, "{rep:?}");
    assert!(!src.exists());
    assert!(e.root.join("PNG/Explosion.png").exists());
    let d = lib.detail(id).unwrap();
    assert_eq!(d.folder_rel, "PNG");
    assert!(d.row.favorite);
    assert_eq!(d.tags, vec!["fuego".to_string(), "minecraft".to_string()]);
    assert_eq!(d.notes, "la buena");
    assert_eq!(find(&lib, "fuego"), vec!["Explosion.png".to_string()]);

    // Renombrar conserva la ficha.
    let new = lib.rename_path(&e.root.join("PNG/Explosion.png"), "Explosion final.png").unwrap();
    assert!(new.exists());
    assert_eq!(lib.detail(id).unwrap().row.file_name, "Explosion final.png");

    // Deshacer el renombrado y luego el movimiento.
    lib.undo(None).unwrap();
    assert!(e.root.join("PNG/Explosion.png").exists());
    let r = lib.undo(None).unwrap();
    assert!(r.failed.is_empty(), "{r:?}");
    assert!(src.exists());
    let d = lib.detail(id).unwrap();
    assert_eq!(d.folder_rel, "Green Screens");
    assert!(d.row.favorite);
}

#[test]
fn conflicts_never_overwrite() {
    let e = env();
    write(&e.root.join("A/x.png"), b"nuevo");
    write(&e.root.join("B/x.png"), b"existente");
    let lib = open(&e);
    let root = lib.add_root(&e.root).unwrap();
    scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    let src = vec![e.root.join("A/x.png")];
    let dest = e.root.join("B");
    let conflicts = lib.plan_transfer(&src, &dest).unwrap();
    assert_eq!(conflicts.len(), 1);
    let nope = AtomicBool::new(false);

    let r = lib.transfer(&src, &dest, Mode::Move, OnConflict::Ask, &|_| {}, &nope).unwrap();
    assert_eq!((r.done, r.failed.len()), (0, 1));
    assert_eq!(r.failed[0].code, "exists");
    let r = lib.transfer(&src, &dest, Mode::Move, OnConflict::Skip, &|_| {}, &nope).unwrap();
    assert_eq!(r.skipped, 1);
    assert_eq!(std::fs::read(dest.join("x.png")).unwrap(), b"existente");

    let r = lib.transfer(&src, &dest, Mode::Copy, OnConflict::Rename, &|_| {}, &nope).unwrap();
    assert_eq!(r.done, 1);
    assert_eq!(std::fs::read(dest.join("x (2).png")).unwrap(), b"nuevo");
    assert_eq!(std::fs::read(dest.join("x.png")).unwrap(), b"existente");
    assert!(e.root.join("A/x.png").exists(), "copiar no quita el original");

    // Mover una carpeta dentro de sí misma no se permite.
    let r = lib.transfer(&[e.root.join("A")], &e.root.join("A"), Mode::Move, OnConflict::Ask, &|_| {}, &nope).unwrap();
    assert_eq!(r.done, 0);
}

#[test]
fn folders_create_rename_move_keep_ids() {
    let e = env();
    write(&e.root.join("Sonidos/Impactos/golpe.wav"), b"wav");
    let lib = open(&e);
    let root = lib.add_root(&e.root).unwrap();
    scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    let id = id_of(&lib, "golpe.wav");
    lib.add_tags(&[id], &["impacto".into()]).unwrap();

    let nueva = lib.create_folder(&e.root, "Efectos").unwrap();
    assert!(nueva.is_dir());
    assert!(lib.folders().unwrap().iter().any(|f| f.rel == "Efectos"));

    // Renombrar la carpeta padre mueve todo el subárbol en la base de datos.
    let impactos_id = lib.folders().unwrap().iter().find(|f| f.rel == "Sonidos/Impactos").unwrap().id;
    lib.rename_path(&e.root.join("Sonidos"), "SFX").unwrap();
    let f = lib.folders().unwrap();
    let imp = f.iter().find(|x| x.id == impactos_id).expect("misma carpeta (mismo id)");
    assert_eq!(imp.rel, "SFX/Impactos");
    let d = lib.detail(id).unwrap();
    assert_eq!(d.folder_rel, "SFX/Impactos");
    assert_eq!(d.tags, vec!["impacto".to_string()]);

    // Mover la carpeta dentro de otra.
    let nope = AtomicBool::new(false);
    lib.transfer(&[e.root.join("SFX")], &e.root.join("Efectos"), Mode::Move, OnConflict::Ask, &|_| {}, &nope).unwrap();
    assert!(e.root.join("Efectos/SFX/Impactos/golpe.wav").exists());
    assert_eq!(lib.detail(id).unwrap().folder_rel, "Efectos/SFX/Impactos");
}

#[test]
fn changes_made_while_closed_are_detected() {
    let e = env();
    write(&e.root.join("Green Screens/Explosion.png"), b"png-data-123");
    write(&e.root.join("Green Screens/borrar.png"), b"x");
    {
        let lib = open(&e);
        let root = lib.add_root(&e.root).unwrap();
        scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
        let id = id_of(&lib, "Explosion.png");
        lib.add_tags(&[id], &["fuego".into()]).unwrap();
    }
    // Krea cerrada: el usuario mueve, borra y añade con el Explorador.
    std::fs::create_dir_all(e.root.join("PNG")).unwrap();
    std::fs::rename(e.root.join("Green Screens/Explosion.png"), e.root.join("PNG/Explosion.png")).unwrap();
    std::fs::remove_file(e.root.join("Green Screens/borrar.png")).unwrap();
    write(&e.root.join("PNG/nuevo.png"), b"n");

    let lib = open(&e);
    let root = lib.roots()[0].clone();
    let rep = scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    assert_eq!(rep.moved, 1, "{rep:?}");
    assert_eq!(rep.added, 1);
    let id = id_of(&lib, "Explosion.png");
    let d = lib.detail(id).unwrap();
    assert_eq!(d.folder_rel, "PNG");
    assert_eq!(d.tags, vec!["fuego".to_string()], "las etiquetas siguen al archivo movido");
    assert_eq!(lib.count(&q_all()).unwrap(), 2);
}

#[test]
fn unplugged_drive_marks_nothing_missing() {
    let e = env();
    write(&e.root.join("a.png"), b"a");
    let lib = open(&e);
    let root = lib.add_root(&e.root).unwrap();
    scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    let parked = e.root.with_file_name("Krea-desconectado");
    std::fs::rename(&e.root, &parked).unwrap();
    let rep = scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    assert!(!rep.available);
    assert_eq!(lib.count(&q_all()).unwrap(), 1);
    assert_eq!(lib.count(&Query { view: View::Missing, ..q_all() }).unwrap(), 0);
    std::fs::rename(&parked, &e.root).unwrap();
}

#[test]
fn live_sync_with_external_changes() {
    let e = env();
    write(&e.root.join("Green Screens/Explosion.png"), b"png-data");
    std::fs::create_dir_all(e.root.join("PNG")).unwrap();
    let lib = open(&e);
    let root = lib.add_root(&e.root).unwrap();
    scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    let id = id_of(&lib, "Explosion.png");
    lib.add_tags(&[id], &["fuego".into()]).unwrap();
    let engine = krea_core::watch::SyncEngine::start(lib.clone());
    engine.refresh();
    assert!(engine.is_watching(root.id));
    std::thread::sleep(Duration::from_millis(300));

    let wait = |what: &str, f: &dyn Fn() -> bool| {
        let t = Instant::now();
        while !f() {
            assert!(t.elapsed() < Duration::from_secs(10), "no se detectó: {what}");
            std::thread::sleep(Duration::from_millis(100));
        }
    };

    // Mover con el «Explorador».
    std::fs::rename(e.root.join("Green Screens/Explosion.png"), e.root.join("PNG/Explosion.png")).unwrap();
    wait("movimiento", &|| lib.detail(id).map(|d| d.folder_rel == "PNG" && !d.row.missing).unwrap_or(false));
    assert_eq!(lib.detail(id).unwrap().tags, vec!["fuego".to_string()]);

    // Crear archivo y carpeta con contenido.
    write(&e.root.join("PNG/nuevo.png"), b"nuevo");
    let tmp_out = e.root.with_file_name("fuera");
    write(&tmp_out.join("Pack/uno.wav"), b"1");
    write(&tmp_out.join("Pack/dos.wav"), b"2");
    std::fs::rename(tmp_out.join("Pack"), e.root.join("Pack")).unwrap();
    wait("altas", &|| lib.count(&q_all()).unwrap() == 4);

    // Renombrar una carpeta.
    std::fs::rename(e.root.join("Pack"), e.root.join("Pack SFX")).unwrap();
    wait("carpeta renombrada", &|| lib.folders().unwrap().iter().any(|f| f.rel == "Pack SFX"));
    assert_eq!(lib.count(&q_all()).unwrap(), 4);

    // Borrar.
    std::fs::remove_file(e.root.join("PNG/nuevo.png")).unwrap();
    wait("borrado", &|| lib.count(&q_all()).unwrap() == 3);

    // Modificar contenido: se regenera la miniatura (nueva revisión).
    let before = lib.detail(id).unwrap().thumb_rev;
    std::thread::sleep(Duration::from_millis(20));
    write(&e.root.join("PNG/Explosion.png"), b"png-data-modificado");
    wait("modificación", &|| lib.detail(id).map(|d| d.thumb_rev > before).unwrap_or(false));

    // Una operación de Krea + su eco del vigilante no duplica nada (sin bucles).
    lib.transfer(&[e.root.join("PNG/Explosion.png")], &e.root.join("Green Screens"), Mode::Move, OnConflict::Ask, &|_| {}, &AtomicBool::new(false)).unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(lib.count(&q_all()).unwrap(), 3);
    assert_eq!(lib.detail(id).unwrap().folder_rel, "Green Screens");
    engine.stop();
}

#[test]
fn trash_and_restore() {
    let e = env();
    write(&e.root.join("borrame.png"), b"adios");
    let lib = open(&e);
    let root = lib.add_root(&e.root).unwrap();
    scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    let p = e.root.join("borrame.png");
    let r = lib.trash_paths(&[p.clone()]).unwrap();
    if !r.failed.is_empty() {
        eprintln!("Papelera no disponible en este entorno: {:?}", r.failed);
        return;
    }
    assert!(!p.exists());
    assert_eq!(lib.count(&q_all()).unwrap(), 0);
    // La raíz nunca se borra.
    assert_eq!(lib.trash_paths(&[e.root.clone()]).unwrap().failed.len(), 1);
    let u = lib.undo(None).unwrap();
    assert!(u.failed.is_empty(), "{u:?}");
    assert!(p.exists(), "restaurado desde la Papelera");
    assert_eq!(std::fs::read(&p).unwrap(), b"adios");
}

#[test]
fn interrupted_copy_is_cleaned_on_start() {
    let e = env();
    write(&e.root.join("A/grande.mp4"), b"contenido");
    let lib = open(&e);
    lib.add_root(&e.root).unwrap();
    // Simula un corte de luz a mitad de una copia entre discos.
    let tmp = e.root.join("B/.grande.mp4.krea-partial-99");
    write(&tmp, b"conte");
    {
        let c = rusqlite::Connection::open(lib.db_path()).unwrap();
        c.execute("INSERT INTO op_groups (id, label, created_at) VALUES (9, 'Mover', 0)", []).unwrap();
        c.execute(
            "INSERT INTO ops (group_id, kind, src, dst, tmp, state, created_at) VALUES (9, 'move', ?, ?, ?, 'copying', 0)",
            [e.root.join("A/grande.mp4").display().to_string(), e.root.join("B/grande.mp4").display().to_string(), tmp.display().to_string()],
        )
        .unwrap();
    }
    let notes = lib.recover_interrupted().unwrap();
    assert_eq!(notes.len(), 1);
    assert!(!tmp.exists());
    assert!(e.root.join("A/grande.mp4").exists(), "el original sigue intacto");
}

#[test]
fn migrates_krea_15_catalog() {
    let e = env();
    let old_files = e.root.with_file_name("Descargas");
    write(&old_files.join("explosion_verde.mp4"), b"v");
    write(&old_files.join("cancion epica.mp3"), b"m");
    write(&old_files.join("bruh.wav"), b"b");
    let legacy = e.data.with_file_name("krea15").join("krea.sqlite");
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    {
        let c = rusqlite::Connection::open(&legacy).unwrap();
        c.execute_batch(include_str!("fixtures/krea15_schema.sql")).unwrap();
        let musica: i64 = c.query_row("SELECT id FROM categories WHERE name = 'Música'", [], |r| r.get(0)).unwrap();
        c.execute("INSERT INTO categories (name, parent_id, sort) VALUES ('Épica', ?, 0)", [musica]).unwrap();
        let epica = c.last_insert_rowid();
        let gs: i64 = c.query_row("SELECT id FROM categories WHERE name = 'Green Screen'", [], |r| r.get(0)).unwrap();
        let ins = |path: &Path, name: &str, cat: Option<i64>, fav: i64, notes: &str| {
            c.execute(
                "INSERT INTO assets (path, path_key, display_name, file_name, ext, kind, category_id, favorite, notes, imported_at, mood_auto)
                 VALUES (?1, lower(?1), ?2, ?3, 'x', 'video', ?4, ?5, ?6, 0, 'Épica')",
                rusqlite::params![path.display().to_string(), name, path.file_name().unwrap().to_string_lossy(), cat, fav, notes],
            )
            .unwrap();
            c.last_insert_rowid()
        };
        let a1 = ins(&old_files.join("explosion_verde.mp4"), "Explosión verde", Some(gs), 1, "para shorts");
        ins(&old_files.join("cancion epica.mp3"), "cancion epica", Some(epica), 0, "");
        ins(&old_files.join("bruh.wav"), "bruh", None, 0, "");
        c.execute("INSERT INTO tags (name) VALUES ('minecraft')", []).unwrap();
        c.execute("INSERT INTO asset_tags (asset_id, tag_id) VALUES (?, 1)", [a1]).unwrap();
        c.execute("INSERT INTO collections (name, created_at) VALUES ('Video creeper', 0)", []).unwrap();
        c.execute("INSERT INTO collection_items (collection_id, asset_id) VALUES (1, ?)", [a1]).unwrap();
    }
    let before = std::fs::read(&legacy).unwrap();

    let lib = open(&e);
    let root = lib.create_library(e.root.parent().unwrap(), "Krea", true).unwrap();
    let sum = lib.legacy_inspect(&legacy).unwrap();
    assert_eq!((sum.assets, sum.favorites, sum.tags, sum.collections, sum.found_on_disk), (3, 1, 1, 1, 3));
    lib.legacy_import(&legacy).unwrap();
    let plan = lib.legacy_plan(&legacy, root.id).unwrap();
    assert_eq!(plan.items.len(), 2);
    assert_eq!(plan.uncategorized, 1);
    let rep = lib.legacy_organize(&plan, Mode::Copy, OnConflict::Rename, &|_| {}, &AtomicBool::new(false)).unwrap();
    assert_eq!(rep.done, 2, "{rep:?}");
    assert!(e.root.join("Green Screen/explosion_verde.mp4").exists());
    assert!(e.root.join("Música/Épica/cancion epica.mp3").exists());
    assert!(old_files.join("explosion_verde.mp4").exists(), "copiar conserva los originales");

    let id = id_of(&lib, "explosion_verde.mp4");
    let d = lib.detail(id).unwrap();
    assert!(d.row.favorite);
    assert_eq!(d.notes, "para shorts");
    assert_eq!(d.tags, vec!["minecraft".to_string()]);
    assert_eq!(d.display_name.as_deref(), Some("Explosión verde"));
    assert_eq!(lib.collections().unwrap()[0].count, 1);
    assert_eq!(std::fs::read(&legacy).unwrap(), before, "el catálogo de 1.5 no se modifica");
}

#[test]
fn thumbnails_and_metadata_with_ffmpeg() {
    let Ok(ffmpeg) = which("ffmpeg") else {
        eprintln!("FFmpeg no está instalado: prueba omitida");
        return;
    };
    let ffprobe = which("ffprobe").ok();
    let e = env();
    std::fs::create_dir_all(e.root.join("media")).unwrap();
    let img = image::RgbaImage::from_fn(800, 600, |x, y| image::Rgba([(x % 255) as u8, (y % 255) as u8, 90, if x < 400 { 255 } else { 120 }]));
    img.save(e.root.join("media/alfa.png")).unwrap();
    image::RgbImage::from_pixel(640, 480, image::Rgb([200, 30, 30])).save(e.root.join("media/rojo.jpg")).unwrap();
    let ok = std::process::Command::new(&ffmpeg)
        .args(["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-shortest", "-pix_fmt", "yuv420p"])
        .arg(e.root.join("media/clip.mp4"))
        .status()
        .unwrap()
        .success();
    assert!(ok);
    let lib = open(&e);
    let root = lib.add_root(&e.root).unwrap();
    scan::scan_root(&lib, &root, &|_, _| {}).unwrap();
    let worker = krea_core::worker::Worker::start(lib.clone(), krea_core::media::Tools { ffmpeg: Some(ffmpeg.clone()), ffprobe }, 2);
    let t = Instant::now();
    loop {
        let rows = lib.page(&q_all(), 0, 10).unwrap();
        if rows.iter().all(|r| r.thumb_state != 0) && rows.iter().all(|r| r.width.is_some()) {
            break;
        }
        assert!(t.elapsed() < Duration::from_secs(30), "miniaturas sin terminar: {rows:?}");
        std::thread::sleep(Duration::from_millis(100));
    }
    worker.stop();
    let rows = lib.page(&q_all(), 0, 10).unwrap();
    let get = |n: &str| rows.iter().find(|r| r.file_name == n).unwrap().clone();
    let alfa = get("alfa.png");
    assert!(alfa.has_alpha);
    assert_eq!(alfa.thumb_state, 2, "con alfa → PNG");
    assert_eq!((alfa.width, alfa.height), (Some(800), Some(600)));
    let thumb = image::open(alfa.thumb.as_ref().unwrap()).unwrap();
    assert!(thumb.width() <= 320 && thumb.height() <= 320);
    assert_eq!(get("rojo.jpg").thumb_state, 1);
    let clip = get("clip.mp4");
    assert_eq!(clip.thumb_state, 1);
    assert_eq!((clip.width, clip.height), (Some(320), Some(240)));
    assert!((clip.duration.unwrap() - 3.0).abs() < 0.2);
    let d = lib.detail(clip.id).unwrap();
    assert!(d.has_audio);

    let peaks = krea_core::media::waveform(&worker.tools(), &e.root.join("media/clip.mp4"), 200, &AtomicBool::new(false)).unwrap();
    // 3 s a 4 kHz = 120 bloques: no se inventan más picos de los que hay.
    assert!(peaks.len() > 100 && peaks.len() <= 200, "{}", peaks.len());
    assert!(peaks.iter().any(|p| *p > 0.5));
}

fn which(bin: &str) -> Result<PathBuf, ()> {
    std::env::var_os("PATH")
        .and_then(|p| std::env::split_paths(&p).map(|d| d.join(bin)).find(|c| c.is_file()))
        .ok_or(())
}

/// Importar una carpeta que contiene otra que ya estaba en Krea: la absorbe sin perder nada
/// (mismos ids, etiquetas, favoritos) y sin tocar los archivos del disco.
#[test]
fn linking_a_parent_folder_absorbs_the_inner_one() {
    let e = env();
    let pack = e.root.join("Pack Minecraft");
    write(&pack.join("Vertical/01_Lluvia.mp4"), b"v1");
    write(&pack.join("Vertical/02_Barrido.mp4"), b"v2");
    write(&pack.join("Horizontal/01_Lluvia_16x9.mp4"), b"h1");
    let lib = open(&e);
    let inner = lib.add_root(&pack.join("Vertical")).unwrap();
    scan::scan_root(&lib, &inner, &|_, _| {}).unwrap();
    let id = id_of(&lib, "01_Lluvia.mp4");
    lib.update_asset(&[id], &AssetPatch { favorite: Some(true), ..Default::default() }).unwrap();
    lib.add_tags(&[id], &["lluvia".into()]).unwrap();
    let folder_before = lib.detail(id).unwrap().row.folder_id;

    // Una carpeta de dentro de otra que ya está: se rechaza con un mensaje claro.
    assert!(lib.add_root(&pack.join("Vertical")).is_err());

    let outer = lib.add_root(&pack).unwrap();
    assert_eq!(lib.roots().len(), 1, "la carpeta de dentro pasa a formar parte de la nueva");
    scan::scan_root(&lib, &outer, &|_, _| {}).unwrap();
    assert_eq!(lib.count(&q_all()).unwrap(), 3);
    let d = lib.detail(id).unwrap();
    assert_eq!(d.folder_rel, "Vertical");
    assert_eq!(d.row.folder_id, folder_before, "la carpeta conserva su id");
    assert!(d.row.favorite);
    assert_eq!(d.tags, vec!["lluvia".to_string()]);
    assert_eq!(find(&lib, "lluvia").len(), 2);
    assert!(pack.join("Vertical/01_Lluvia.mp4").exists(), "no se mueve nada en el disco");

    // Mover entre las carpetas importadas = mover en el Explorador.
    let src = pack.join("Vertical/01_Lluvia.mp4");
    let rep = lib.transfer(&[src.clone()], &pack.join("Horizontal"), Mode::Move, OnConflict::Ask, &|_| {}, &AtomicBool::new(false)).unwrap();
    assert_eq!(rep.done, 1, "{rep:?}");
    assert!(!src.exists() && pack.join("Horizontal/01_Lluvia.mp4").exists());
    assert_eq!(lib.detail(id).unwrap().folder_rel, "Horizontal");
    assert!(lib.list_roots().unwrap().iter().all(|r| !r.created), "es una carpeta del usuario, no una biblioteca creada por Krea");
}

#[test]
fn created_library_is_remembered() {
    let e = env();
    let lib = open(&e);
    lib.create_library(&e.root, "Krea", true).unwrap();
    let other = e.root.join("Mis sonidos");
    std::fs::create_dir_all(&other).unwrap();
    lib.add_root(&other).unwrap();
    let roots = lib.list_roots().unwrap();
    assert_eq!(roots.iter().filter(|r| r.created).count(), 1);
    assert!(roots.iter().find(|r| r.name == "Mis sonidos").is_some_and(|r| !r.created));
}
