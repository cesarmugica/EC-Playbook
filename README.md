# EC-Playbook

Pizarra para **explicar jugadas de futbol americano sobre el video del partido**, y sacar un MP4 listo para subir a YouTube — gratis, para Windows.

| | |
|---|---|
| ⬇️ **Descargar** | [Última versión](https://github.com/cesarmugica/EC-Playbook/releases/latest) · [Historial de versiones](CHANGELOG.md) |
| 💬 **Reportar** | [Reportar un problema](https://github.com/cesarmugica/EC-Playbook/issues/new) |

## Cómo instalar

1. Entra a la **[última versión](https://github.com/cesarmugica/EC-Playbook/releases/latest)**, descarga `EC-Playbook-Setup-x.y.z.exe` y ejecútalo. No pide permisos de administrador.
   - Si Windows muestra «Windows protegió tu PC»: **Más información → Ejecutar de todas formas** (el instalador no está firmado).
2. Abre **EC-Playbook** desde el escritorio o el menú Inicio. Se abre en su propia ventana.
3. Escribe el nombre de tu jugada, dale **➕ Nuevo proyecto** y agrega el video con **🎞 Video**.

**Actualizar:** EC-Playbook busca versión nueva al abrirse (y con **🔄 Buscar actualización**). Cuando hay una, dale **⬆ Actualizar**: guarda tu proyecto, se cierra, se instala sola y se vuelve a abrir. También puedes instalar la [última versión](https://github.com/cesarmugica/EC-Playbook/releases/latest) encima de la que tienes: no se pierden tus proyectos.

## Qué hace

- **Dibuja sobre el video:** flechas, rutas curvas, motion punteado, bloqueos (⊥), lápiz libre, círculos, cuadros, triángulos, X y O, jugadores con número, 🔦 reflector (oscurece todo menos al jugador), zonas, texto, línea de golpeo (azul) y de primera y diez (amarilla). Los trazos se dibujan solos, como en la transmisión, y pueden **📍 seguir al jugador**.
- **✂ Cortar y armar:** del partido completo sacas solo las jugadas que quieres y las unes; quitas pedazos, recortas, divides, **❄ congelas** el cuadro, **🐢 cámara lenta**, **🔍 acercar**, y transiciones (fundido a negro, destello blanco).
- **🏈 Pizarra (pantalla dividida):** se prende y se apaga por tramo. De un lado el video y del otro el campo visto desde arriba; lo corres a la yarda de la jugada, mueves la línea de primera y diez y eliges hacia dónde ataca la ofensiva.
- **📋 65 formaciones** (ofensivas, defensivas, coberturas y equipos especiales): caen en la pizarra, las acomodas y guardas las tuyas.
- **🎬 Biblioteca del canal:** tu intro, outro y cortinillas, listas para ponerlas entre cada jugada.
- **🎙 Narra** con tu micrófono y **🔊 sonidos** libres de uso (silbato, ovación…).
- **🔴 En vivo:** el video corre y explicas como en la TV (congelar, cámara lenta, regresar, pizarra, dibujar y hablar). Al terminar, todo queda editable.
- **⬆ Exportar para YouTube:** MP4 1080p H.264 + AAC, a 30 o 60 cuadros/s, y **🖼 miniatura** de 1280×720. Los guardas donde tú elijas.

Tus proyectos quedan en `C:\Users\<tú>\EC-Playbook\Proyectos`. Borrar un proyecto nunca borra tus videos.

## Cómo está hecho

- `src/ecplaybook_server.py`: servidor local (solo `127.0.0.1:8799`) y FFmpeg para importar, grabar la voz y exportar.
- `src/web/`: la ventana (Edge en modo aplicación). `board.js` dibuja los trazos y la pizarra igual en la vista previa y en el video final.
- `windows/build.ps1` + `windows/ecplaybook.iss`: GitHub Actions baja FFmpeg, compila con PyInstaller, **prueba que el programa compilado exporte un video** y arma el instalador con Inno Setup. Cada `APP_VERSION` nueva publica un Release.
- Datos: `%LOCALAPPDATA%\EC-Playbook` (`config.json`, `logs\ecplaybook.log`).

## Componentes

- [FFmpeg](https://ffmpeg.org) (GPL, build de gyan.dev) — video y audio.
- Sonidos de fábrica: **CC0 / dominio público** ([Meta Open Sound](https://github.com/facebookincubator/meta-open-sound) y sintetizados).
- Las formaciones son las estándar del futbol americano (las que usan los equipos de la NFL y del colegial).

EC-Playbook no tiene relación con la NFL ni con ningún equipo. Usa videos tuyos o con permiso, y revisa las reglas de YouTube sobre contenido de terceros.
