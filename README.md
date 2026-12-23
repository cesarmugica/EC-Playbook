# EC-Playbook

Pizarra para explicar jugadas de futbol americano sobre el video del partido, y sacar un MP4 listo para YouTube.

- **Dibuja sobre el video:** flechas, rutas curvas, motion punteado, bloqueos (⊥), círculos, cuadros, triángulos, X y O, jugadores con número, reflector (oscurece todo menos al jugador), zonas, texto, línea de golpeo (azul) y de primera y diez (amarilla). Los trazos se dibujan solos, como en la transmisión, y pueden **seguir al jugador** con puntos de seguimiento.
- **Edición:** varios videos en la línea de tiempo (intro, jugadas, outro), recortar, dividir, **congelar** el cuadro, **cámara lenta**, **acercar** (zoom).
- **🏈 Pizarra (pantalla dividida):** se prende y se apaga por tramo. De un lado el video y del otro el campo visto desde arriba, con **65 formaciones** (ofensivas, defensivas, coberturas y equipos especiales). Las puedes mover y guardar como tuyas.
- **🎙 Voz y 🔊 sonidos:** narra con el micrófono. Trae sonidos libres (silbato, ovación…).
- **🔴 En vivo:** el video corre y explicas como en la TV (congelar, cámara lenta, regresar, pizarra, dibujar, hablar). Al terminar, todo queda editable.
- **⬆ Exportar:** MP4 1080p H.264 + AAC (lo que recomienda YouTube), 30 o 60 cuadros/s, y miniatura de 1280×720.

Todo corre en tu PC (servidor local 127.0.0.1:8799, con FFmpeg). Tus proyectos quedan en `~/EC-Playbook/Proyectos` y los videos en `~/EC-Playbook/Videos`.

Instalador de Windows: pestaña **Releases**. Lo arma GitHub Actions (`windows/build.ps1`).
