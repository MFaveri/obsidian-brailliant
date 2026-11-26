// Renderiza o bloco ```text-art``` na pré-visualização: tenta colorir
// cada caractere com (1) cores "gravadas" dentro do próprio bloco, se
// existirem (não depende da imagem original), ou (2) a cor real da
// imagem original lida do vault, como alternativa. Também oferece um
// controle de zoom (CSS scale) sobre o canvas.
// Se nada disso estiver disponível, cai para texto monoespaçado puro.
//
// IMPORTANTE: o canvas e seu tamanho final são criados de forma SÍNCRONA,
// antes de qualquer `await`. Isso evita que o bloco mude de altura depois
// que a imagem termina de carregar — é o que causava a nota "pulando"/
// rolando sozinha (o Obsidian recria esses blocos toda vez que entram na
// tela ao rolar, e um salto de altura tardio empurra o scroll).

import { TFile } from "obsidian";
import type Img2TextPlugin from "./main";
import { decodeRGB332, decodeRGB565, hexToByte, hexToWord16 } from "./palette";

const HEADER_RE = /^<!--\s*img2text\s+src="([^"]+)"\s+cols=(\d+)\s+rows=(\d+)\s+mode=(braille|ascii)(?:\s+baked=(true|false))?(?:\s+colorbits=(8|16))?\s*-->\s*$/;
const COLOR_SENTINEL = "#COLORS#";

interface ArtMeta {
  src: string;
  cols: number;
  rows: number;
  mode: "braille" | "ascii";
  colorBits: 8 | 16;
}

function parseSource(source: string): { meta: ArtMeta | null; body: string[]; colorLines: string[] | null } {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const first = lines[0] ?? "";
  const m = HEADER_RE.exec(first.trim());
  if (!m) {
    return { meta: null, body: lines.filter((l) => l.length > 0 || lines.length === 1), colorLines: null };
  }
  const meta: ArtMeta = {
    src: m[1],
    cols: parseInt(m[2], 10),
    rows: parseInt(m[3], 10),
    mode: m[4] as any,
    colorBits: m[6] === "16" ? 16 : 8, // blocos antigos (sem colorbits) eram RGB332/8 bits
  };
  const rest = lines.slice(1);
  const sentinelIdx = rest.indexOf(COLOR_SENTINEL);
  let body: string[];
  let colorLines: string[] | null = null;
  if (sentinelIdx !== -1) {
    body = rest.slice(0, sentinelIdx);
    colorLines = rest.slice(sentinelIdx + 1);
    while (colorLines.length && colorLines[colorLines.length - 1] === "") colorLines.pop();
  } else {
    body = rest;
  }
  while (body.length && body[body.length - 1] === "") body.pop();
  return { meta, body, colorLines };
}

function decodeBakedColors(meta: ArtMeta, colorLines: string[]): Uint8ClampedArray | null {
  try {
    const chars = meta.colorBits === 16 ? 4 : 2;
    const colors = new Uint8ClampedArray(meta.cols * meta.rows * 3);
    for (let cy = 0; cy < meta.rows && cy < colorLines.length; cy++) {
      const line = colorLines[cy];
      for (let cx = 0; cx < meta.cols; cx++) {
        const hex = line.substr(cx * chars, chars);
        if (hex.length < chars) continue;
        const [r, g, b] = meta.colorBits === 16 ? decodeRGB565(hexToWord16(hex)) : decodeRGB332(hexToByte(hex));
        const idx = (cy * meta.cols + cx) * 3;
        colors[idx] = r; colors[idx + 1] = g; colors[idx + 2] = b;
      }
    }
    return colors;
  } catch (e) {
    return null;
  }
}

function mimeFromExt(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    case "webp":
      return "image/webp";
    default:
      return "image/png";
  }
}

function renderPlain(el: HTMLElement, body: string[]) {
  const pre = el.createEl("pre", { cls: "img2text-plain" });
  pre.textContent = body.join("\n");
}

// Cache em memória: evita reler/redecodificar a imagem original toda vez
// que o Obsidian desmonta e remonta o widget (acontece ao rolar em Live
// Preview). Só é usado quando o bloco NÃO tem cores gravadas.
const colorCache = new Map<string, Uint8ClampedArray>();

function cacheKey(file: TFile, meta: ArtMeta): string {
  return `${file.path}|${file.stat.mtime}|${meta.cols}x${meta.rows}|${meta.mode}`;
}

async function computeCellColors(
  plugin: Img2TextPlugin,
  file: TFile,
  meta: ArtMeta
): Promise<{ colors: Uint8ClampedArray } | null> {
  const key = cacheKey(file, meta);
  const cached = colorCache.get(key);
  if (cached) return { colors: cached };

  try {
    const bytes = await plugin.app.vault.readBinary(file);
    const blob = new Blob([bytes], { type: mimeFromExt(file.path) });
    const bitmap = await createImageBitmap(blob);
    const gridW = meta.mode === "braille" ? meta.cols * 2 : meta.cols;
    const gridH = meta.mode === "braille" ? meta.rows * 4 : meta.rows;
    const canvas = document.createElement("canvas");
    canvas.width = gridW;
    canvas.height = gridH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, gridW, gridH);
    const { data } = ctx.getImageData(0, 0, gridW, gridH);

    const colors = new Uint8ClampedArray(meta.cols * meta.rows * 3);
    const subW = meta.mode === "braille" ? 2 : 1;
    const subH = meta.mode === "braille" ? 4 : 1;
    for (let cy = 0; cy < meta.rows; cy++) {
      for (let cx = 0; cx < meta.cols; cx++) {
        let r = 0, g = 0, b = 0, n = 0;
        for (let dy = 0; dy < subH; dy++) {
          for (let dx = 0; dx < subW; dx++) {
            const px = cx * subW + dx;
            const py = cy * subH + dy;
            const idx = (py * gridW + px) * 4;
            r += data[idx]; g += data[idx + 1]; b += data[idx + 2];
            n++;
          }
        }
        const outIdx = (cy * meta.cols + cx) * 3;
        colors[outIdx] = r / n;
        colors[outIdx + 1] = g / n;
        colors[outIdx + 2] = b / n;
      }
    }
    if (colorCache.size > 30) {
      const firstKey = colorCache.keys().next().value;
      if (firstKey) colorCache.delete(firstKey);
    }
    colorCache.set(key, colors);
    return { colors };
  } catch (e) {
    return null;
  }
}

function buildControls(container: HTMLElement, plugin: Img2TextPlugin, canvas: HTMLCanvasElement) {
  const bar = container.createDiv({ cls: "img2text-controls" });
  bar.createSpan({ text: "Zoom: " });
  const label = bar.createSpan({ text: plugin.settings.zoomPercent + "%" });
  const slider = bar.createEl("input", { type: "range" }) as HTMLInputElement;
  slider.min = "15";
  slider.max = "200";
  slider.step = "5";
  slider.value = String(plugin.settings.zoomPercent);
  slider.style.verticalAlign = "middle";
  slider.style.marginLeft = "8px";
  const applyZoom = (pct: number) => {
    canvas.style.width = pct + "%";
    canvas.style.height = "auto";
    label.textContent = pct + "%";
  };
  applyZoom(plugin.settings.zoomPercent);
  slider.addEventListener("input", () => {
    const pct = parseInt(slider.value, 10);
    applyZoom(pct);
  });
  slider.addEventListener("change", async () => {
    plugin.settings.zoomPercent = parseInt(slider.value, 10);
    await plugin.saveSettings();
  });
}

function paintCanvas(
  canvas: HTMLCanvasElement,
  body: string[],
  meta: ArtMeta,
  cellW: number,
  cellH: number,
  colors: Uint8ClampedArray | null
) {
  const ctx = canvas.getContext("2d")!;
  const isDark = document.body.classList.contains("theme-dark");
  const bg = getComputedStyle(document.body).getPropertyValue("--background-primary").trim() || (isDark ? "#1e1e1e" : "#ffffff");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = `${cellH - 2}px monospace`;
  ctx.textBaseline = "top";

  const plainColor = isDark ? "#dcdcdc" : "#202020";
  const factor = isDark ? 1.35 : 0.8; // garante contraste contra o fundo

  for (let cy = 0; cy < meta.rows && cy < body.length; cy++) {
    const line = body[cy];
    for (let cx = 0; cx < meta.cols && cx < line.length; cx++) {
      const ch = line[cx];
      if (ch === " " || ch === "\u2800") continue; // célula vazia, não desenha
      if (colors) {
        const idx = (cy * meta.cols + cx) * 3;
        let r = colors[idx] * factor;
        let g = colors[idx + 1] * factor;
        let b = colors[idx + 2] * factor;
        if (isDark) {
          r = Math.min(255, r); g = Math.min(255, g); b = Math.min(255, b);
        }
        ctx.fillStyle = `rgb(${r | 0},${g | 0},${b | 0})`;
      } else {
        ctx.fillStyle = plainColor;
      }
      ctx.fillText(ch, cx * cellW, cy * cellH);
    }
  }
}

export async function renderArtBlock(plugin: Img2TextPlugin, source: string, el: HTMLElement) {
  const { meta, body, colorLines } = parseSource(source);
  el.empty();
  const container = el.createDiv({ cls: "img2text-container" });

  if (!meta || !plugin.settings.colorizePreview) {
    renderPlain(container, body);
    return;
  }

  // Tamanho final definido AGORA, de forma síncrona — nunca muda depois,
  // mesmo que a imagem ainda esteja carregando/decodificando.
  const cellH = plugin.settings.cellSize;
  const cellW = Math.round(cellH * 0.58);
  const canvas = container.createEl("canvas") as HTMLCanvasElement;
  canvas.width = meta.cols * cellW;
  canvas.height = meta.rows * cellH;
  canvas.style.display = "block";
  canvas.style.maxWidth = "100%";
  canvas.style.width = plugin.settings.zoomPercent + "%";
  canvas.style.height = "auto";
  buildControls(container, plugin, canvas);

  // Caso 1: cores gravadas no próprio bloco — decodificação é síncrona,
  // não depende do arquivo original (pode ter sido apagado do vault).
  if (colorLines && colorLines.length) {
    const baked = decodeBakedColors(meta, colorLines);
    paintCanvas(canvas, body, meta, cellW, cellH, baked);
    return;
  }

  // Caso 2: sem cores gravadas — desenha mono já (instantâneo) e tenta
  // colorir ao vivo lendo a imagem original do vault, se ainda existir.
  paintCanvas(canvas, body, meta, cellW, cellH, null);

  const file = plugin.app.vault.getAbstractFileByPath(meta.src);
  if (!(file instanceof TFile)) return;

  const result = await computeCellColors(plugin, file, meta);
  if (result) {
    paintCanvas(canvas, body, meta, cellW, cellH, result.colors); // repintura in-place, mesma caixa
  }
}
