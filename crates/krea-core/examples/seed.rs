//! Crea una biblioteca de prueba (carpetas reales con imágenes y archivos) para probar la app.
//! Uso: cargo run -p krea-core --example seed -- <carpeta-datos> <carpeta-cache> <carpeta-biblioteca> <n>
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (data, cache, root, n) = (&a[1], &a[2], std::path::PathBuf::from(&a[3]), a[4].parse::<usize>().unwrap());
    let folders = ["Green Screen", "Efectos de sonido", "Música/Épica", "Imágenes y PNG", "Modelos 3D", "Transiciones"];
    let words = ["explosion", "whoosh", "creeper", "fuego", "impacto", "lluvia", "click", "humo", "glitch", "luz"];
    for i in 0..n {
        let f = folders[i % folders.len()];
        let ext = match f { "Efectos de sonido" | "Música/Épica" => "wav", "Modelos 3D" => "glb", _ => "png" };
        let p = root.join(f).join(format!("{} {} {i}.{ext}", words[i % 10], words[(i / 10) % 10]));
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        if ext == "png" && i % 4 == 0 {
            let c = [(i * 37 % 255) as u8, (i * 91 % 255) as u8, (i * 13 % 255) as u8];
            image::RgbImage::from_fn(640, 360, |x, y| image::Rgb([c[0] ^ (x as u8), c[1], c[2] ^ (y as u8)])).save(&p).unwrap();
        } else {
            std::fs::write(&p, i.to_le_bytes()).unwrap();
        }
    }
    let (lib, _) = krea_core::Library::open(std::path::Path::new(data), std::path::Path::new(cache)).unwrap();
    lib.add_root(&root).unwrap();
    println!("ok");
}
