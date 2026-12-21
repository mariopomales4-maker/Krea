# Cómo usar Krea 2

## Primera vez
Al abrir Krea 2, elige una de estas opciones:
- **Crear una biblioteca nueva**: Krea crea la carpeta `Krea` (por ejemplo, en Documentos) con Green Screen, Efectos de sonido, Música, Imágenes y PNG, Modelos 3D, etc.
- **Usar una carpeta que ya tengo**: Krea muestra sus subcarpetas tal cual, sin copiar ni mover nada.

Si tenías **Krea 1.x**, el mismo asistente ofrece:
1. **Traer etiquetas, favoritos, notas y colecciones.** Se aplican a los archivos cuando aparecen en tus carpetas. El catálogo de 1.x no se modifica: puedes seguir abriendo Krea 1.x.
2. **Convertir sus carpetas en carpetas reales.** Copia (recomendado) o mueve cada archivo a la carpeta que tenía en 1.x, con vista previa y sin sobrescribir nada.

## Lo que cambió respecto a 1.x
| Antes (1.x) | Ahora (2.0) |
|---|---|
| Las carpetas de Krea eran solo organización interna | Son **carpetas reales** del Explorador |
| «Mover a carpeta» no tocaba el disco | **Mueve el archivo de verdad**; Ctrl+Z lo deshace |
| «Quitar de la biblioteca» | **Enviar a la Papelera** (recuperable con Ctrl+Z o desde la Papelera) |
| Importar = registrar o copiar | **Añadir** = copiar a la carpeta (o a la sugerida por el nombre); los originales no se tocan |
| Relocalizar archivos perdidos | No hace falta: si el archivo aparece en cualquier carpeta de la biblioteca, Krea lo reconoce con sus datos |

## Día a día
- **Mover, renombrar, crear o eliminar carpetas**: clic derecho en un recurso o en una carpeta. Todo se refleja en el Explorador.
- **Desde el Explorador**: mueve, renombra, copia o borra como siempre; Krea se actualiza sola en uno o dos segundos.
- **Arrastrar a Premiere o DaVinci**: arrastra la miniatura. Se entrega el archivo original, sin cambios.
- **Soltar en Krea** desde Windows: sobre una carpeta, va ahí; sobre la biblioteca, a la carpeta sugerida por el nombre y el tipo.
- **Buscar**: escribe en la barra superior (sin tildes, por el principio de las palabras: «explo» encuentra «Explosión»). O usa **✦ Preguntar** con una frase.
- **Deshacer**: Ctrl+Z, o *Ajustes › Carpetas, actualizaciones y Claude › Historial*.
- **Nunca se sobrescribe nada**: con nombres repetidos, Krea pregunta o guarda «Nombre (2)».

## Seguridad de tus archivos
- Lo eliminado va a la **Papelera de reciclaje**. En unidades de red (sin Papelera), Krea no borra.
- Si se corta la luz a mitad de una copia entre discos, al abrir Krea limpia la copia incompleta y el original sigue intacto.
- Un disco externo desconectado no marca nada como borrado. Al reconectarlo, Krea lo vuelve a leer sola.
- Archivos abiertos en otro programa (por ejemplo, Premiere): Krea avisa de que están en uso y no los toca.

## Restaurar una copia del catálogo (manual en 2.0)
1. Cierra Krea.
2. En `Documentos\Krea\Copias de seguridad`, elige la copia `Krea2-…sqlite`.
3. Cópiala a `%APPDATA%\Krea\v2\` con el nombre `krea2.sqlite`, reemplazando la actual (guarda antes la actual por si acaso).
4. Abre Krea.
