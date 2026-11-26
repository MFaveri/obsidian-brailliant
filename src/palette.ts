// Codificação compacta de cor por célula para "gravar" a arte de texto de
// forma independente da imagem original.
// - RGB332 (legado): 3 bits R, 3 bits G, 2 bits B = 256 cores, 2 hex/célula.
// - RGB565 (padrão atual): 5 bits R, 6 bits G, 5 bits B = 65536 cores,
//   4 hex/célula — bem mais fiel à cor original, ainda é texto puro.

export function encodeRGB332(r: number, g: number, b: number): number {
  const rq = (r >> 5) & 0x7; // 3 bits
  const gq = (g >> 5) & 0x7; // 3 bits
  const bq = (b >> 6) & 0x3; // 2 bits
  return (rq << 5) | (gq << 2) | bq;
}

export function decodeRGB332(byte: number): [number, number, number] {
  const rq = (byte >> 5) & 0x7;
  const gq = (byte >> 2) & 0x7;
  const bq = byte & 0x3;
  const r = Math.round((rq / 7) * 255);
  const g = Math.round((gq / 7) * 255);
  const b = Math.round((bq / 3) * 255);
  return [r, g, b];
}

export function encodeRGB565(r: number, g: number, b: number): number {
  const r5 = (r >> 3) & 0x1f; // 5 bits
  const g6 = (g >> 2) & 0x3f; // 6 bits
  const b5 = (b >> 3) & 0x1f; // 5 bits
  return (r5 << 11) | (g6 << 5) | b5;
}

export function decodeRGB565(word: number): [number, number, number] {
  const r5 = (word >> 11) & 0x1f;
  const g6 = (word >> 5) & 0x3f;
  const b5 = word & 0x1f;
  const r = Math.round((r5 / 31) * 255);
  const g = Math.round((g6 / 63) * 255);
  const b = Math.round((b5 / 31) * 255);
  return [r, g, b];
}

const HEX = "0123456789abcdef";

export function byteToHex(b: number): string {
  return HEX[(b >> 4) & 0xf] + HEX[b & 0xf];
}

export function hexToByte(h: string): number {
  const v = parseInt(h, 16);
  return Number.isNaN(v) ? 0 : v;
}

export function word16ToHex(w: number): string {
  return byteToHex((w >> 8) & 0xff) + byteToHex(w & 0xff);
}

export function hexToWord16(h: string): number {
  const v = parseInt(h, 16);
  return Number.isNaN(v) ? 0 : v;
}

