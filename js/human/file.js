// 推定選択率のモデルのファイルを読む（zip のまま選ばれたときは、中から取り出す）

const u8 = async b => new Uint8Array(await b.arrayBuffer());
export async function sha256(blob) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join('');
}

// zip の中のファイル一覧 {名前（フォルダを除く）: 中身を Blob で返す関数}
async function readZip(blob) {
  const tail = await u8(blob.slice(-65558)), tv = new DataView(tail.buffer);
  let e = tail.length - 22;
  while (e >= 0 && tv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('zip を読めませんでした（途中で切れているかもしれません）');
  const n = tv.getUint16(e + 10, true), at = tv.getUint32(e + 16, true);
  const dir = await u8(blob.slice(at, at + tv.getUint32(e + 12, true))), v = new DataView(dir.buffer), out = {};
  for (let i = 0, p = 0; i < n; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), off = v.getUint32(p + 42, true);
    const path = new TextDecoder().decode(dir.subarray(p + 46, p + 46 + nl)), name = path.split('/').pop();
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    if (!name || name.startsWith('._')) continue; // フォルダと、Mac が足す付属ファイル
    out[name] = async () => {
      const h = new DataView((await u8(blob.slice(off, off + 30))).buffer), from = off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      const body = blob.slice(from, from + size);
      if (method === 0) return body;
      if (method !== 8) throw new Error('この zip の圧縮方式には対応していません');
      return new Response(body.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    };
  }
  return out;
}

// 重みのファイルが、計算できる形（shogi-human-policy v0.1.1 と同じ大きさ・並び）か確かめる
async function checkShape(blob) {
  const bad = new Error('推定選択率のモデルのファイルではないようです');
  try {
    const n = Number(new DataView(await blob.slice(0, 8).arrayBuffer()).getBigUint64(0, true));
    if (n > 1e6) throw bad;
    const info = JSON.parse(await blob.slice(8, 8 + n).text());
    delete info.__metadata__;
    const count = Object.values(info).reduce((s, t) => s + (t.dtype === 'F32' ? t.shape.reduce((x, y) => x * y, 1) : NaN), 0);
    if (count !== 14723681 || String(info.smolgen_w.shape) !== '64,9025' || !info['encoder.9.q.weight'] || info['encoder.10.q.weight'] || blob.size !== 8 + n + count * 4) throw bad;
  } catch (e) { throw bad; }
}

// 選ばれたファイル（policy.safetensors か、それと manifest.json の入った zip）を読む: {blob, sha, version}
export async function readModelFile(file) {
  let blob = file, version = '', want = '';
  if (await file.slice(0, 4).text() === 'PK\x03\x04') {
    const z = await readZip(file);
    if (!z['policy.safetensors']) throw new Error('zip の中に policy.safetensors がありません');
    blob = await z['policy.safetensors']();
    if (z['manifest.json']) {
      const m = JSON.parse(await (await z['manifest.json']()).text());
      version = String(m.model_version || '');
      want = (m.files && m.files['policy.safetensors']) || '';
    }
  }
  await checkShape(blob);
  const sha = await sha256(blob);
  if (want && want !== sha) throw new Error('ファイルが壊れているようです。もう一度入手してください');
  return { blob, sha, version };
}
