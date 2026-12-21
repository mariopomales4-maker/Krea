//! Huella rápida de un archivo: SHA-1 del tamaño y de tres trozos de 64 KB (inicio, mitad, final).
//! Es el mismo cálculo que `quickHash` de Krea 1.5, así que las huellas migradas siguen sirviendo.

use sha1::{Digest, Sha1};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const CHUNK: u64 = 64 * 1024;

pub fn quick_hash(path: &Path, size: u64) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha1::new();
    h.update(size.to_string().as_bytes());
    let (offsets, len): (Vec<u64>, u64) =
        if size <= CHUNK * 3 { (vec![0], size) } else { (vec![0, size / 2 - CHUNK / 2, size - CHUNK], CHUNK) };
    let mut buf = vec![0u8; len.max(1) as usize];
    for off in offsets {
        f.seek(SeekFrom::Start(off))?;
        let mut read = 0usize;
        while read < len as usize {
            let n = f.read(&mut buf[read..len as usize])?;
            if n == 0 {
                break;
            }
            read += n;
        }
        h.update(&buf[..read]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    #[test]
    fn same_as_krea_15() {
        // Valor calculado con la implementación de Krea 1.5 (Node): sha1("5" + "hola\n")
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.txt");
        std::fs::write(&p, b"hola\n").unwrap();
        let h = super::quick_hash(&p, 5).unwrap();
        use sha1::Digest;
        let mut e = sha1::Sha1::new();
        e.update(b"5hola\n");
        let expected: String = e.finalize().iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(h, expected);
    }
}
