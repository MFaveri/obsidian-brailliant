// Núcleo de conversão imagem -> arte de texto (Braille ou ASCII).
// Roda 100% no navegador embutido do Obsidian via Canvas, sem libs externas.

import { encodeRGB565, word16ToHex } from "./palette";

export type CharsetMode = "braille" | "ascii";

export interface ConvertOptions {
  mode: CharsetMode;
  columns: number; // nº de colunas de caracteres na saída
  invert: boolean; // inverte claro/escuro
  dither: boolean; // Floyd-Steinberg (recomendado para braille)
  gamma: number; // >1 escurece meios-tons, <1 clareia (1 = neutro)
  bakeColors: boolean; // grava a cor de cada célula no próprio bloco de texto
}

export const DEFAULT_CONVERT_OPTIONS: ConvertOptions = {
  mode: "braille",
  columns: 220,
  invert: false,
  dither: true,
  gamma: 1.0,
  bakeColors: true,
};

// Correção de aspecto: uma célula de caractere monoespaçado é ~2x mais alta
// que larga. Ajusta a razão de linhas para a arte não ficar "esticada".
const CHAR_ASPECT = 0.5;

const ASCII_RAMP = " .:-=+*#%@"; // claro -> escuro

async function loadBitmap(bytes: ArrayBuffer, mimeType: string): Promise<ImageBitmap> {
  const blob = new Blob([bytes], { type: mimeType || "image/png" });
  return await createImageBitmap(blob);
}

function drawToGrid(bitmap: ImageBitmap, pixelW: number, pixelH: number): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = pixelW;
  canvas.height = pixelH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, pixelW, pixelH);
  return ctx.getImageData(0, 0, pixelW, pixelH).data;
}

function grayscaleFromRgba(data: Uint8ClampedArray, gamma: number, invert: boolean): Float32Array {
  const out = new Float32Array(data.length / 4);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3] / 255;
    // compõe sobre fundo branco se houver transparência
    const rr = r * a + 255 * (1 - a);
    const gg = g * a + 255 * (1 - a);
    const bb = b * a + 255 * (1 - a);
    let lum = 0.299 * rr + 0.587 * gg + 0.114 * bb; // 0..255
    lum = 255 * Math.pow(lum / 255, gamma);
    if (invert) lum = 255 - lum;
    out[p] = lum;
  }
  return out;
}

function floydSteinbergThreshold(gray: Float32Array, w: number, h: number): Uint8Array {
  // trabalha numa cópia; 0 = escuro(tinta), 255 = claro(vazio)
  const buf = Float32Array.from(gray);
  const bw = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const old = buf[idx];
      const newVal = old < 128 ? 0 : 255;
      bw[idx] = newVal;
      const err = old - newVal;
      if (x + 1 < w) buf[idx + 1] += (err * 7) / 16;
      if (y + 1 < h) {
        if (x > 0) buf[idx + w - 1] += (err * 3) / 16;
        buf[idx + w] += (err * 5) / 16;
        if (x + 1 < w) buf[idx + w + 1] += (err * 1) / 16;
      }
    }
  }
  return bw; // 0 ou 255 por pixel
}

function toAscii(gray: Float32Array, cols: number, rows: number): string {
  const lines: string[] = [];
  for (let y = 0; y < rows; y++) {
    let line = "";
    for (let x = 0; x < cols; x++) {
      const lum = gray[y * cols + x]; // 0..255, 0=escuro
      const idx = Math.min(
        ASCII_RAMP.length - 1,
        Math.floor(((255 - lum) / 255) * (ASCII_RAMP.length - 1))
      );
      line += ASCII_RAMP[idx];
    }
    lines.push(line.replace(/\s+$/u, (m) => " ".repeat(m.length))); // preserva largura
  }
  return lines.join("\n");
}

// Ordem padrão dos pontos Braille Unicode (U+2800 + bitmask):
// dot1(bit0) dot4(bit3)
// dot2(bit1) dot5(bit4)
// dot3(bit2) dot6(bit5)
// dot7(bit6) dot8(bit7)
const DOT_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

function toBraille(bw: Uint8Array, pixelW: number, cols: number, rows: number): string {
  const lines: string[] = [];
  for (let cy = 0; cy < rows; cy++) {
    let line = "";
    for (let cx = 0; cx < cols; cx++) {
      let mask = 0;
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const px = cx * 2 + dx;
          const py = cy * 4 + dy;
          const v = bw[py * pixelW + px]; // 0 = escuro(tinta)
          if (v === 0) mask |= DOT_BITS[dy][dx];
        }
      }
      line += String.fromCodePoint(0x2800 + mask);
    }
    lines.push(line);
  }
  return lines.join("\n");
}

export interface ConvertResult {
  text: string;
  columns: number;
  rows: number;
  sourceWidth: number;
  sourceHeight: number;
  colorHexLines?: string[]; // presente apenas quando opts.bakeColors
}

// Calcula a cor média de cada célula (bloco subW x subH de pixels) e já
// codifica em hexadecimal compacto (RGB565, 4 chars/célula), pronto para
// ser "gravado" no bloco de texto — independe da imagem original depois.
function bakeColorLines(
  data: Uint8ClampedArray,
  pixelW: number,
  cols: number,
  rows: number,
  subW: number,
  subH: number
): string[] {
  const lines: string[] = [];
  for (let cy = 0; cy < rows; cy++) {
    let line = "";
    for (let cx = 0; cx < cols; cx++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = 0; dy < subH; dy++) {
        for (let dx = 0; dx < subW; dx++) {
          const px = cx * subW + dx;
          const py = cy * subH + dy;
          const idx = (py * pixelW + px) * 4;
          r += data[idx]; g += data[idx + 1]; b += data[idx + 2];
          n++;
        }
      }
      const word = encodeRGB565(r / n, g / n, b / n);
      line += word16ToHex(word);
    }
    lines.push(line);
  }
  return lines;
}

export async function imageToTextArt(
  bytes: ArrayBuffer,
  mimeType: string,
  opts: ConvertOptions
): Promise<ConvertResult> {
  const bitmap = await loadBitmap(bytes, mimeType);
  const aspect = bitmap.height / bitmap.width;
  const cols = Math.max(1, Math.floor(opts.columns));
  const rows = Math.max(1, Math.round(cols * aspect * CHAR_ASPECT));

  if (opts.mode === "ascii") {
    const pixelW = cols, pixelH = rows;
    const data = drawToGrid(bitmap, pixelW, pixelH);
    const gray = grayscaleFromRgba(data, opts.gamma, opts.invert);
    const text = toAscii(gray, cols, rows);
    const colorHexLines = opts.bakeColors ? bakeColorLines(data, pixelW, cols, rows, 1, 1) : undefined;
    return { text, columns: cols, rows, sourceWidth: bitmap.width, sourceHeight: bitmap.height, colorHexLines };
  }

  // braille: grade de subpixels 2x largura, 4x altura
  const pixelW = cols * 2;
  const pixelH = rows * 4;
  const data = drawToGrid(bitmap, pixelW, pixelH);
  const gray = grayscaleFromRgba(data, opts.gamma, opts.invert);
  const bw = opts.dither
    ? floydSteinbergThreshold(gray, pixelW, pixelH)
    : Uint8Array.from(gray, (v) => (v < 128 ? 0 : 255));
  const text = toBraille(bw, pixelW, cols, rows);
  const colorHexLines = opts.bakeColors ? bakeColorLines(data, pixelW, cols, rows, 2, 4) : undefined;
  return { text, columns: cols, rows, sourceWidth: bitmap.width, sourceHeight: bitmap.height, colorHexLines };
}
