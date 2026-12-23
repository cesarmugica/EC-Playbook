"""Icono de EC-Playbook: balón de americano con una ruta (X → flecha) sobre fondo morado.
Genera src/web/img/ecplaybook.svg, ecplaybook.png (256) y ecplaybook.ico (16…256). Necesita Playwright y Pillow."""
import io
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

OUT = Path(__file__).resolve().parents[1] / "src" / "web" / "img"
SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8569ff"/><stop offset="1" stop-color="#4a2fc0"/></linearGradient>
<linearGradient id="ball" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b8693a"/><stop offset="1" stop-color="#7a3c1c"/></linearGradient></defs>
<rect x="8" y="8" width="240" height="240" rx="56" fill="url(#bg)"/>
<g transform="rotate(-35 118 140)">
  <ellipse cx="118" cy="140" rx="74" ry="44" fill="url(#ball)" stroke="#3a1a08" stroke-width="5"/>
  <path d="M62 112 Q118 96 174 112 M62 168 Q118 184 174 168" stroke="#fff" stroke-width="6" fill="none" stroke-linecap="round"/>
  <path d="M90 140 H146" stroke="#fff" stroke-width="7" stroke-linecap="round"/>
  <path d="M100 129 v22 M112 129 v22 M124 129 v22 M136 129 v22" stroke="#fff" stroke-width="6" stroke-linecap="round"/>
</g>
<path d="M150 214 C 190 200, 214 170, 206 118" stroke="#ffd400" stroke-width="13" fill="none" stroke-linecap="round"/>
<path d="M188 124 L206 92 L224 126 Z" fill="#ffd400" stroke="#ffd400" stroke-width="6" stroke-linejoin="round"/>
<path d="M40 44 L72 76 M72 44 L40 76" stroke="#fff" stroke-width="12" stroke-linecap="round"/>
</svg>"""
SMALL = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8569ff"/><stop offset="1" stop-color="#4a2fc0"/></linearGradient></defs>
<rect x="0" y="0" width="256" height="256" rx="56" fill="url(#bg)"/>
<g transform="rotate(-35 128 128)"><ellipse cx="128" cy="128" rx="100" ry="60" fill="#a65a2e" stroke="#3a1a08" stroke-width="8"/>
<path d="M80 128 H176" stroke="#fff" stroke-width="16" stroke-linecap="round"/><path d="M100 108 v40 M128 108 v40 M156 108 v40" stroke="#fff" stroke-width="13" stroke-linecap="round"/></g></svg>"""


def render(page, svg: str, size: int) -> Image.Image:
    page.set_viewport_size({"width": size, "height": size})
    page.set_content(f"<html><body style='margin:0;background:transparent'>{svg.replace('<svg ', f'<svg width=\"{size}\" height=\"{size}\" ', 1)}</body></html>")
    return Image.open(io.BytesIO(page.screenshot(omit_background=True, clip={"x": 0, "y": 0, "width": size, "height": size}))).convert("RGBA")


OUT.mkdir(parents=True, exist_ok=True)
(OUT / "ecplaybook.svg").write_text(SVG, encoding="utf-8")
with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page()
    big = render(page, SVG, 256)
    big.save(OUT / "ecplaybook.png")
    sizes = {s: render(page, SVG if s > 32 else SMALL, s) for s in (16, 24, 32, 48, 64, 128, 256)}
    b.close()
sizes[256].save(OUT / "ecplaybook.ico", sizes=[(s, s) for s in sizes], append_images=[sizes[s] for s in sizes if s != 256])
print("listo", OUT)
