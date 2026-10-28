# Krea — compilación automática para Windows

Este repositorio compila **Krea** para Windows con GitHub Actions.

1. Al subir los archivos, se ejecuta solo «Compilar Krea para Windows» (pestaña **Actions**).
2. Cuando termina con ✔, descarga el artefacto **Krea-para-Windows**.
3. Descomprímelo y abre `Instalar Krea 1.0.0.exe` o `Krea sin instalar\Krea.exe`.

El código fuente está en `krea-codigo.zip`. Cada compilación abre el `Krea.exe` resultante en Windows y ejecuta una autoprueba; si falla, no se publica el ejecutable.
