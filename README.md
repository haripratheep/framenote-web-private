# FrameNote Web — Private

A free, open-access, 100% in-browser video and audio transcriber. **No server, no uploads, no accounts, no analytics, no watermark.**

## Privacy guarantee

- Files play directly from disk via `URL.createObjectURL(file)`.
- Only the audio track is extracted locally using [`mediabunny`](https://github.com/Vanilagy/mediabunny) + WebCodecs (never loads multi-GB videos into RAM; no `ffmpeg.wasm`).
- Zero outbound calls except downloading the ONNX model weights on first visit (governed by strict `<meta http-equiv="Content-Security-Policy">` in `index.html`). Fonts are bundled locally.

## First-load download size & browser tips

- **WebGPU with `shader-f16` (`q4f16`):** **~376 MB** (`358.7 MiB`), cached in the browser Cache API after the first visit.
- **CPU / WASM fallback (`q4`):** **~547 MB** (`521.9 MiB`), cached after the first visit — noticeably slower than WebGPU.
- Use **Chrome or Edge** for fastest WebGPU speed and best `MP4` / `MOV` WebCodecs support.
- **Key terms (hotwords):** available in the desktop app. This browser build does not ship key terms because native hotwords are unsupported in the ONNX model and experimental JS logit-boosting produced false word insertions in testing.

## Local development & tests

```powershell
npm.cmd install
npm.cmd test
npm.cmd run build
```

## Deploy (free static host)

Build produces a purely static site in `dist/` (note `dist/assets/ort-wasm-*.wasm` is ~28.7 MB raw / ~7.2 MB gzip; confirm your host's single-file limit allows 30 MB — **GitHub Pages** allows up to 100 MB per file, **Cloudflare Pages** allows 25 MiB per file so check WASM size before choosing Cloudflare).

To redeploy with GitHub Pages:
1. Run `npm.cmd run build`.
2. Push the `dist/` contents to the `gh-pages` branch of your static hosting repo.
3. GitHub Pages automatically serves the updated site within ~1 minute.
