# Changelog

All notable changes to this project are documented here.

## 1.0.0 — Initial release

- Image → Unicode text art conversion (Braille Unicode or ASCII density ramp).
- Floyd–Steinberg dithering for accurate tonal range on real photos.
- Color baking: per-cell color encoded as RGB565 hex digits directly in the code block, so converted art survives deletion of the source image.
- In-note colored canvas viewer with a zoom slider in reading view, decoded synchronously (no layout jump / no scroll-jacking while scrolling).
- Commands: convert the image embedded on the cursor line; convert any vault image via a file picker.
- Context menu entries (file explorer + editor), grouped in their own menu section.
- Vault-wide embed replacement: converting a file updates every `![[image]]` / `![alt](image)` reference to it, not just one occurrence.
- Optional auto-delete of the original image after conversion, gated on color data actually having been baked first.
- Settings: mode, columns, invert, dithering, gamma, bake colors, delete original, colorize preview, default zoom, cell size.
