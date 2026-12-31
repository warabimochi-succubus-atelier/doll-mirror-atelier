// 下書き：参考の画像（過去のメイクの写真・自作の下絵）をカメラ映像に重ねる位置の計算と、画像の読み込み
// 仕様書「下書き」を参照
//
// 位置は、映像の中央を原点とし、映像の幅を 1 とする座標で持つ（解像度によらないように）。
// t = { x, y：画像の中心, s：画像の幅, rot：回転（ラジアン） }

import * as G from './geom.js';

/** 重ねる画像の長辺の上限（画面に重ねて見るだけなので、撮影画像より小さくてよい） */
const IMAGE_MAX = 2048;
const S_MIN = 0.05, S_MAX = 20;

/** 映像の座標 → 下書きの位置の座標。k：今のズーム倍率 ÷ 位置を合わせ始めたときのズーム倍率 */
export const toUnit = (p, fw, fh, k = 1) => [(p[0] - fw / 2) / (k * fw), (p[1] - fh / 2) / (k * fw)];

/** 画像の全体が映像に収まる最初の位置 */
export const fit = (w, h, fw, fh) => ({ x: 0, y: 0, s: Math.min(1, (fh / fw) * (w / h)), rot: 0 });

/** 画像の座標 → 映像の座標 */
export const matrix = (t, w, h, fw, fh, k = 1) => G.mul(
  G.T(fw / 2, fh / 2), G.S(k * fw), G.T(t.x, t.y), G.R(t.rot), G.S(t.s / w), G.T(-w / 2, -h / 2),
);

/**
 * 画像を見失わないようにする。画像の中心が映像の中にあるか、映像の中央に画像がかかっていればよい
 * （画像のどの部分も映像の中央に持ってこられる。縦長の写真で、上のほうにある顔を中央に合わせられるように）。
 * どちらでもなければ、近いほうへ戻す
 * @param lim { y：映像の高さ ÷ 幅 ÷ 2, asp：画像の高さ ÷ 幅 }
 */
function keep(t, lim) {
  const c = [G.clamp(t.x, -0.5, 0.5), G.clamp(t.y, -lim.y, lim.y)];
  // 映像の中央を、画像の向きに合わせた座標（画像の中心が原点）で見て、画像の中に収める
  const p = G.apv(G.R(-t.rot), [-t.x, -t.y]), hx = t.s / 2, hy = hx * lim.asp;
  const q = G.apv(G.R(t.rot), [-G.clamp(p[0], -hx, hx), -G.clamp(p[1], -hy, hy)]);
  const dist = (a) => Math.hypot(a[0] - t.x, a[1] - t.y);
  const [x, y] = dist(c) <= dist(q) ? c : q;
  return { ...t, x, y };
}

/** at を中心に f 倍・rot 回転し、at が to に来るように動かす */
export function transform(t, at, to, f, rot, lim) {
  const s = G.clamp(t.s * f, S_MIN, S_MAX), r = s / t.s;
  const [dx, dy] = G.apv(G.R(rot), [(t.x - at[0]) * r, (t.y - at[1]) * r]);
  return keep({ x: to[0] + dx, y: to[1] + dy, s, rot: t.rot + rot }, lim);
}

/** 指の動き（1本：移動、2本：移動・拡大縮小・回転）を当てる。from・to：動かし始めと今の指の位置 */
export function gesture(t, from, to, lim) {
  if (from.length < 2) return transform(t, from[0], to[0], 1, 0, lim);
  const [a, b] = from, [c, d] = to;
  const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const v0 = [b[0] - a[0], b[1] - a[1]], v1 = [d[0] - c[0], d[1] - c[1]];
  const f = Math.hypot(...v1) / Math.max(1e-6, Math.hypot(...v0));
  return transform(t, mid(a, b), mid(c, d), f, Math.atan2(v1[1], v1[0]) - Math.atan2(v0[1], v0[0]), lim);
}

/** 選んだファイルを Canvas にする（端末の外へは送らない）。画像として読めなければ例外 */
export async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    if (!w0 || !h0) throw new Error('画像の大きさが分かりません');
    const s = Math.min(1, IMAGE_MAX / Math.max(w0, h0));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * s)); c.height = Math.max(1, Math.round(h0 * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}
