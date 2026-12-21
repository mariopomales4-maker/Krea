//! Banco de rendimiento del núcleo con bibliotecas sintéticas de 1.000, 10.000 y 50.000 archivos
//! en una carpeta temporal. Uso: `cargo run --release -p krea-core --example bench [-- 1000 10000 50000]`
//!
//! Mide tiempos reales y la memoria del proceso (RSS). No mide la interfaz.

use krea_core::query::{Query, Sort};
use krea_core::{scan, Library};
use std::time::Instant;

fn rss_mb() -> (f64, f64) {
    #[cfg(target_os = "linux")]
    {
        let s = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
        let get = |k: &str| s.lines().find(|l| l.starts_with(k)).and_then(|l| l.split_whitespace().nth(1)).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 1024.0;
        (get("VmRSS:"), get("VmHWM:"))
    }
    #[cfg(not(target_os = "linux"))]
    {
        (0.0, 0.0)
    }
}

const KINDS: [&str; 6] = ["mp4", "png", "wav", "mp3", "glb", "jpg"];
const WORDS: [&str; 12] = ["explosion", "whoosh", "creeper", "fuego", "impacto", "lluvia", "click", "transicion", "humo", "epica", "glitch", "luz"];

fn main() {
    let sizes: Vec<usize> = std::env::args().skip(1).filter_map(|a| a.parse().ok()).collect();
    let sizes = if sizes.is_empty() { vec![1_000, 10_000, 50_000] } else { sizes };
    println!("| Archivos | Escaneo inicial | Re-escaneo sin cambios | Contar todo | Página 200 | Búsqueda «explosion» | Carpeta | RSS tras escanear | Pico RSS | Base de datos |");
    println!("|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for n in sizes {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Krea");
        for i in 0..n {
            let folder = format!("{}/{}", ["Green Screen", "PNG", "Sounds", "Music", "3D", "Videos"][i % 6], i % 40);
            let p = root.join(folder).join(format!("{} {} {i}.{}", WORDS[i % 12], WORDS[(i / 12) % 12], KINDS[i % 6]));
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, i.to_le_bytes()).unwrap();
        }
        let (lib, _rx) = Library::open(&dir.path().join("data"), &dir.path().join("cache")).unwrap();
        let r = lib.add_root(&root).unwrap();
        let t = Instant::now();
        let rep = scan::scan_root(&lib, &r, &|_, _| {}).unwrap();
        let t_scan = t.elapsed();
        assert_eq!(rep.added, n);
        let (rss_after, _) = rss_mb();
        let t = Instant::now();
        scan::scan_root(&lib, &r, &|_, _| {}).unwrap();
        let t_rescan = t.elapsed();
        let q = Query { sort: Sort::Name, ..Default::default() };
        let t = Instant::now();
        let total = lib.count(&q).unwrap();
        let t_count = t.elapsed();
        let t = Instant::now();
        let page = lib.page(&q, (total / 2).max(0), 200).unwrap();
        let t_page = t.elapsed();
        assert_eq!(page.len(), 200.min(n));
        let qs = Query { text: "explosion".into(), sort: Sort::Name, ..Default::default() };
        let t = Instant::now();
        let hits = lib.count(&qs).unwrap();
        let first = lib.page(&qs, 0, 200).unwrap();
        let t_search = t.elapsed();
        assert!(hits > 0 && !first.is_empty());
        let folder = lib.folders().unwrap().into_iter().find(|f| f.rel == "PNG").unwrap();
        let qf = Query { folder_id: Some(folder.id), recursive: true, sort: Sort::Name, ..Default::default() };
        let t = Instant::now();
        let _ = lib.count(&qf).unwrap();
        let _ = lib.page(&qf, 0, 200).unwrap();
        let t_folder = t.elapsed();
        let (_, peak) = rss_mb();
        let db = std::fs::metadata(lib.db_path()).map(|m| m.len()).unwrap_or(0) as f64 / 1024.0 / 1024.0;
        println!(
            "| {n} | {:.0} ms | {:.0} ms | {:.1} ms | {:.1} ms | {:.1} ms ({hits}) | {:.1} ms | {rss_after:.0} MB | {peak:.0} MB | {db:.1} MB |",
            t_scan.as_secs_f64() * 1e3,
            t_rescan.as_secs_f64() * 1e3,
            t_count.as_secs_f64() * 1e3,
            t_page.as_secs_f64() * 1e3,
            t_search.as_secs_f64() * 1e3,
            t_folder.as_secs_f64() * 1e3
        );
    }
}
