// Web 版のファイル（リポジトリ直下）を www/ に写す。Windows アプリはこの www/ を中に入れる。
// Web 版はビルドなしのままにするため、写すだけで中身は変えない。
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(here, 'www');
const ITEMS = ['index.html', 'manifest.webmanifest', 'sw.js', 'LICENSES.md', 'css', 'js', 'engine', 'templates', 'data', 'icons'];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const it of ITEMS) {
  const src = join(root, it);
  if (!existsSync(src)) throw new Error('見つかりません: ' + it);
  cpSync(src, join(out, it), { recursive: true });
}
console.log('www/ に写しました: ' + ITEMS.join(', '));
