// 画像の処理：輪郭（エッジ）の抽出、鮮明さ・照明の左右差の判定、メイク成分の抽出
// 処理はすべて端末内で行う

import { axis, sideOf, alongOf, bbox, clamp } from './geom.js';

export function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}
const ctx2d = (c, opt) => c.getContext('2d', opt);

/** 縮小した画像を作る（判定・輪郭の抽出は縮小した画像で行い、処理を軽くする） */
function shrink(src, maxSide, sx = 0, sy = 0, sw = src.width, sh = src.height) {
  const s = Math.min(1, maxSide / Math.max(sw, sh));
  const c = canvas(sw * s, sh * s);
  ctx2d(c, { willReadFrequently: true }).drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}
function gray(img) {
  const d = img.data, g = new Float32Array(img.width * img.height);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return g;
}

// ---------------- 輪郭（エッジ） ----------------

/**
 * 画像の輪郭を白い線（透明な背景）の画像にする。前回の撮影画像の輪郭表示と、ミラーの「輪郭のみ」で共通に使う
 * @returns {HTMLCanvasElement} 長辺 1280px 以下の画像（表示時に元の大きさへ引き伸ばす）
 */
export function edgeMask(src) {
  const c = shrink(src, 1280);
  const w = c.width, h = c.height, cx = ctx2d(c, { willReadFrequently: true });
  const img = cx.getImageData(0, 0, w, h);
  let g = gray(img);
  // 細かい模様（肌のきめ・ノイズ）を拾わないよう、軽くぼかしてから求める
  g = blur3(g, w, h);
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1] + g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1];
      const gy = -g[i - w - 1] - 2 * g[i - w] - g[i - w + 1] + g[i + w - 1] + 2 * g[i + w] + g[i + w + 1];
      mag[i] = Math.hypot(gx, gy);
    }
  }
  // しきい値は画像ごとに決める（強い方から約 9% の画素を線にする）
  const hist = new Uint32Array(256);
  for (let i = 0; i < mag.length; i++) hist[Math.min(255, mag[i] >> 2)]++;
  let acc = 0, t = 255;
  const target = mag.length * 0.09;
  for (; t > 0; t--) { acc += hist[t]; if (acc >= target) break; }
  const lo = Math.max(24, t * 4), hi = lo * 1.8;
  const d = img.data;
  for (let i = 0, j = 0; j < mag.length; i += 4, j++) {
    const a = clamp((mag[j] - lo) / (hi - lo), 0, 1);
    d[i] = d[i + 1] = d[i + 2] = 255; d[i + 3] = a * 255;
  }
  cx.putImageData(img, 0, 0);
  return c;
}
function blur3(g, w, h) {
  const o = new Float32Array(g.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) { s += g[yy * w + xx]; n++; }
      }
      o[y * w + x] = s / n;
    }
  }
  return o;
}
/** 輪郭の白い線に色を付ける */
export function tintEdges(mask, color, cache) {
  if (cache && cache.mask === mask && cache.color === color) return cache.canvas;
  const c = cache?.canvas && cache.canvas.width === mask.width && cache.canvas.height === mask.height ? cache.canvas : canvas(mask.width, mask.height);
  const x = ctx2d(c);
  x.globalCompositeOperation = 'copy'; x.drawImage(mask, 0, 0);
  x.globalCompositeOperation = 'source-in'; x.fillStyle = color; x.fillRect(0, 0, c.width, c.height);
  x.globalCompositeOperation = 'source-over';
  if (cache) Object.assign(cache, { mask, color, canvas: c });
  return c;
}

// ---------------- 輪郭の線の色（自動） ----------------

// 基本の線の色（水色）。ヘッドの色が水色に近く見分けにくい場合だけ、緑・ピンクのうち見分けやすいほうにする
export const LINE_BASE = '#5cf2ff';
const LINE_FALLBACK = ['#3dff6e', '#ff5ca8'];
// 水色をやめる色の差の目安（CIELAB の色差 ΔE。ふつうの肌色では 45 前後以上になる）
const LINE_MIN_DE = 40;

/** sRGB（0〜255）→ CIELAB */
function lab([r, g, b]) {
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const deltaE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * 撮影画像のヘッドの範囲（rect。フレームガイドの楕円を囲む矩形）の平均の色から、輪郭の線の色を決める。
 * 基本は水色。ヘッドの色との差が小さい（水色・青系の肌など）場合は、緑・ピンクのうち差の大きいほう
 */
export function lineColorFor(src, rect) {
  const s = Math.min(1, 64 / Math.max(rect.w, rect.h));
  const w = Math.max(1, Math.round(rect.w * s)), h = Math.max(1, Math.round(rect.h * s));
  const c = canvas(w, h), x = ctx2d(c, { willReadFrequently: true });
  x.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  const sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; }
  const n = d.length / 4, head = lab(sum.map((v) => v / n));
  if (deltaE(lab(hexRgb(LINE_BASE)), head) >= LINE_MIN_DE) return LINE_BASE;
  return LINE_FALLBACK.reduce((best, col) => (deltaE(lab(hexRgb(col)), head) > deltaE(lab(hexRgb(best)), head) ? col : best));
}

// ---------------- 白い紙を透明にする（下書き） ----------------

const PAPER_BLOCKS = 12;    // 紙の明るさを調べる区画の数（長辺）
const PAPER_FLOOR = 0.6;    // 区画の明るさの下限（画像全体の紙の明るさに対する比。濃く塗った広い所を紙とみなさないため）
/**
 * 紙の白を透明にする（data を書き換える）。濃い線ほど不透明にし、混ざっている紙の白を色から抜く。
 * 紙の写真は照明でむらができるため、紙の明るさは区画ごとに求め、間をなめらかにつなぐ
 * @param {Uint8ClampedArray} data RGBA
 */
export function whiteToAlpha(data, w, h) {
  const size = Math.max(w, h) / PAPER_BLOCKS, nx = Math.max(1, Math.round(w / size)), ny = Math.max(1, Math.round(h / size));
  const hist = new Uint32Array(nx * ny * 256), all = new Uint32Array(256);
  const bx = (x) => Math.min(nx - 1, Math.floor((x * nx) / w)), by = (y) => Math.min(ny - 1, Math.floor((y * ny) / h));
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 128) continue; // 透明な所は紙ではない
      const v = Math.min(data[i], data[i + 1], data[i + 2]);
      hist[(by(y) * nx + bx(x)) * 256 + v]++; all[v]++;
    }
  }
  // 明るい方から 10% の所の値を、紙の明るさとする
  const bright = (a, o) => {
    let n = 0, acc = 0;
    for (let v = 0; v < 256; v++) n += a[o + v];
    if (!n) return 0;
    for (let v = 255; v > 0; v--) { acc += a[o + v]; if (acc >= n * 0.1) return v; }
    return 0;
  };
  const top = Math.max(1, bright(all, 0));
  const paper = Float32Array.from({ length: nx * ny }, (_, k) => Math.max(bright(hist, k * 256), top * PAPER_FLOOR));
  for (let y = 0; y < h; y++) {
    const gy = clamp(((y + 0.5) * ny) / h - 0.5, 0, ny - 1), y0 = Math.floor(gy), y1 = Math.min(ny - 1, y0 + 1), ty = gy - y0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (!data[i + 3]) continue;
      const gx = clamp(((x + 0.5) * nx) / w - 0.5, 0, nx - 1), x0 = Math.floor(gx), x1 = Math.min(nx - 1, x0 + 1), tx = gx - x0;
      const p = (paper[y0 * nx + x0] * (1 - tx) + paper[y0 * nx + x1] * tx) * (1 - ty) + (paper[y1 * nx + x0] * (1 - tx) + paper[y1 * nx + x1] * tx) * ty;
      const a = 1 - Math.min(data[i], data[i + 1], data[i + 2]) / p; // 紙からの暗さ・色の濃さ
      // 紙のざらつき（差が 6% まで）は消し、差が 30% 以上なら不透明にする
      const k = clamp((a - 0.06) / 0.24, 0, 1);
      if (k > 0) for (let c = 0; c < 3; c++) data[i + c] = (data[i + c] - p * (1 - k)) / k;
      data[i + 3] *= k;
    }
  }
}
/** 白い紙を透明にした画像を作る */
export function withoutPaper(src) {
  const c = canvas(src.width, src.height), x = ctx2d(c, { willReadFrequently: true });
  x.drawImage(src, 0, 0);
  const img = x.getImageData(0, 0, c.width, c.height);
  whiteToAlpha(img.data, c.width, c.height);
  x.putImageData(img, 0, 0);
  return c;
}
/** 透明な所を白で埋めた画像を作る（背景が透明な下絵からも、輪郭を取り出せるように） */
export function onWhite(src) {
  const c = canvas(src.width, src.height), x = ctx2d(c);
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(src, 0, 0);
  return c;
}

// ---------------- 鮮明さ（ピンぼけ・ブレ）・照明の左右差 ----------------

// 鮮明さの基準。これを下回るとピンぼけ・ブレとして知らせる（目安。実機での試作で見直す）
export const SHARP_MIN = 14;

/**
 * 映像の鮮明さを数値にする（ラプラシアンの分散。値が大きいほど鮮明）
 * @param src 映像または画像、rect 判定する範囲（src の画素）
 */
export function sharpness(src, rect) {
  const c = shrink(src, 360, rect.x, rect.y, rect.w, rect.h);
  const w = c.width, h = c.height;
  const g = gray(ctx2d(c, { willReadFrequently: true }).getImageData(0, 0, w, h));
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
      s += l; s2 += l * l; n++;
    }
  }
  if (!n) return 0;
  const m = s / n;
  return s2 / n - m * m;
}

/**
 * 照明の左右差：フレームガイドの楕円の中で、上の部分（額。中心から縦の半径の 0.35 倍より上）の左半分と右半分の明るさを比べる
 * @returns {number} 画面右側の明るさ ÷ 画面左側の明るさ − 1（正：画面右側が明るい）。判定できなければ 0
 */
export function lightBalance(src, w, h, g) {
  const c = shrink(src, 160, 0, 0, w, h);
  const cw = c.width, ch = c.height;
  const d = ctx2d(c, { willReadFrequently: true }).getImageData(0, 0, cw, ch).data;
  const ax = axis(cw, ch, g.angle);
  const ry = (g.frame * ch) / 2, rx = ry * FRAME_ASPECT;
  const top = -ry * 0.35;
  let l = 0, ln = 0, r = 0, rn = 0;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const p = [x + 0.5, y + 0.5];
      const a = alongOf(ax, p), sd = sideOf(ax, p);
      if (a >= top) continue; // 額より下（眉・目・チーク）は含めない
      if ((sd / rx) ** 2 + (a / ry) ** 2 > 1) continue;
      if (Math.abs(sd) < rx * 0.08) continue; // 中心線の近くは除く
      const i = (y * cw + x) * 4;
      const v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (sd > 0) { r += v; rn++; } else { l += v; ln++; }
    }
  }
  if (ln < 20 || rn < 20) return 0;
  return r / rn / (l / ln) - 1;
}
/** フレームガイドの楕円の横÷縦 */
export const FRAME_ASPECT = 0.78;
/** 照明の左右差をこの割合より大きいときに知らせる */
export const LIGHT_DIFF = 0.12;

// ---------------- メイク成分の抽出（仮置きレイヤー） ----------------

/**
 * 囲んだ範囲から、周囲の肌色との差でメイク成分を取り出す
 * @param src 対象の画像（撮影画像）
 * @param poly 囲んだ範囲（src の画素）
 * @param feather 境界のぼかし幅（画素）
 * @param strength 抽出の強さ（0〜1）
 * @returns {{x, y, w, h, layer, fade, erase}}
 *   layer：乗算で重ねるレイヤー（肌色の部分は白＝重ねても変わらない）
 *   fade / erase：元のメイクを「薄くする」「消す」ときに上に描く画像（周囲の肌色で補う）
 */
export function extract(src, poly, feather, strength) {
  const bb = bbox(poly);
  const pad = Math.ceil(feather * 2 + Math.max(8, 0.22 * Math.max(bb.w, bb.h)));
  const x0 = clamp(Math.floor(bb.x - pad), 0, src.width - 1), y0 = clamp(Math.floor(bb.y - pad), 0, src.height - 1);
  const x1 = clamp(Math.ceil(bb.x + bb.w + pad), x0 + 1, src.width), y1 = clamp(Math.ceil(bb.y + bb.h + pad), y0 + 1, src.height);
  const w = x1 - x0, h = y1 - y0;
  const img = ctx2d(src, { willReadFrequently: true }).getImageData(x0, y0, w, h);
  const px = img.data;

  // 囲んだ範囲の形（ぼかす前）
  const mc = canvas(w, h), mx = ctx2d(mc, { willReadFrequently: true });
  mx.fillStyle = '#fff'; mx.beginPath();
  poly.forEach(([x, y], i) => (i ? mx.lineTo(x - x0, y - y0) : mx.moveTo(x - x0, y - y0)));
  mx.closePath(); mx.fill();
  const md = mx.getImageData(0, 0, w, h).data;
  const hard = new Float32Array(w * h);
  for (let i = 0; i < hard.length; i++) hard[i] = md[i * 4 + 3] / 255;

  // 肌色：囲んだ範囲の外側（周囲）の色の中央値
  const hr = new Uint32Array(256), hg = new Uint32Array(256), hb = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < hard.length; i++) {
    if (hard[i] > 0) continue;
    hr[px[i * 4]]++; hg[px[i * 4 + 1]]++; hb[px[i * 4 + 2]]++; n++;
  }
  const med = (hst) => { let a = 0; for (let v = 0; v < 256; v++) { a += hst[v]; if (a >= n / 2) return v; } return 255; };
  const skin = n > 10 ? [med(hr), med(hg), med(hb)] : [230, 210, 200];

  // 境界のぼかし（3回の箱型ぼかしでガウスぼかしに近づける）
  let soft = hard;
  const r = Math.round(feather / 2);
  if (r > 0) for (let k = 0; k < 3; k++) soft = boxBlur(soft, w, h, r);

  // 肌色との差が大きい画素ほどメイク成分とみなす（抽出の強さを上げると、薄い色も拾う）
  const t0 = 42 - 36 * strength, t1 = t0 + 28;
  const L = new ImageData(w, h), F = new ImageData(w, h), E = new ImageData(w, h);
  const ld = L.data, fd = F.data, ed = E.data;
  for (let i = 0; i < soft.length; i++) {
    const j = i * 4, a = soft[i];
    const r0 = px[j], g0 = px[j + 1], b0 = px[j + 2];
    const dr = skin[0] - r0, dg = skin[1] - g0, db = skin[2] - b0;
    const diff = Math.sqrt(dr * dr + dg * dg + db * db) * (dr + dg + db > -30 ? 1 : 0.5);
    const k = clamp((diff - t0) / (t1 - t0), 0, 1);
    for (let c = 0; c < 3; c++) {
      const ratio = Math.min(1, (px[j + c] + 1) / (skin[c] + 1));
      const eff = 1 - k * (1 - ratio);          // 1：肌色のまま、小さいほどメイクが濃い
      ld[j + c] = 255 * eff;
      ed[j + c] = Math.min(255, px[j + c] / Math.max(eff, 0.02));
      fd[j + c] = Math.min(255, px[j + c] / Math.max(1 - 0.55 * k * (1 - ratio), 0.02));
    }
    ld[j + 3] = fd[j + 3] = ed[j + 3] = a * 255;
  }
  const put = (d) => { const c = canvas(w, h); ctx2d(c).putImageData(d, 0, 0); return c; };
  return { x: x0, y: y0, w, h, layer: put(L), fade: put(F), erase: put(E) };
}
function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length), d = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += src[y * w + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s / d;
      s += src[y * w + clamp(x + r + 1, 0, w - 1)] - src[y * w + clamp(x - r, 0, w - 1)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / d;
      s += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
    }
  }
  return out;
}
