// Captures d'écran de l'interface pour le README : Chrome sans fenêtre, piloté par le protocole DevTools.
// Les rushs (vidéo et vignettes) sont floutés et la mini-carte masquée (aucune image de course lisible dans le dépôt).
// Usage : `npm run dev` avec un projet ouvert, puis `node scripts/captures.ts` (Mac, Google Chrome installé).
// Le script ne fait que regarder : il ne modifie pas le projet (déplacements au clavier, pas de clic sur les frises).
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveLayout, type Layouts } from '../packages/core/src/index.ts';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'captures');
const SCRATCH = tmpdir();
const PORT = 9333;
const W = 1600;
const H = 1000;
mkdirSync(OUT, { recursive: true });

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(SCRATCH, 'race-studio-captures-chrome')}`,
  `--window-size=${W},${H}`,
  '--hide-scrollbars',
  '--autoplay-policy=no-user-gesture-required',
  '--no-first-run',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let target: { webSocketDebuggerUrl: string } | undefined;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try {
    target = (await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json()) as typeof target;
  } catch {}
}
if (!target) throw new Error('Chrome ne répond pas');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map<number, (v: any) => void>();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(String(e.data));
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)!(m);
    pending.delete(m.id);
  }
});
function send(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => pending.set(id, (m) => (m.error ? (console.error(method, m.error), r(undefined)) : r(m.result))));
}
async function js(expr: string): Promise<any> {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r?.exceptionDetails) console.error(expr.slice(0, 80), r.exceptionDetails.exception?.description);
  return r?.result?.value;
}
async function key(code: string, keyName: string, modifiers = 0, times = 1) {
  for (let i = 0; i < times; i++) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: keyName, modifiers });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: keyName, modifiers });
  }
}
/** Clique sur le bouton dont le texte commence par `text`. */
async function click(text: string, selector = 'button') {
  const ok = await js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.trim().startsWith(${JSON.stringify(text)})); if (!b) return false; b.click(); return true; })()`);
  if (!ok) console.error('introuvable :', text);
  await sleep(600);
}

// Mini-carte : position dans l'image (format paysage).
const project = (await (await fetch('http://127.0.0.1:4300/api/project')).json()).project as { layouts?: Layouts };
const map = resolveLayout(project.layouts, 'landscape').find((b) => b.kind === 'map')!;

const PRIVACY = `(() => {
  if (!document.getElementById('cap-style')) {
    const s = document.createElement('style');
    s.id = 'cap-style';
    s.textContent = 'video { filter: blur(22px) !important; } .thumb img { filter: blur(3px) saturate(0.9) !important; }';
    document.head.append(s);
  }
  document.querySelectorAll('.cap-mask').forEach((e) => e.remove());
  const frame = document.querySelector('.frame');
  if (frame) {
    const m = document.createElement('div');
    m.className = 'cap-mask';
    Object.assign(m.style, { position: 'absolute', left: '${map.x * 100}%', top: '${map.y * 100}%', width: '${map.w * 100}%', height: '${map.h * 100}%', backdropFilter: 'blur(14px)', borderRadius: '8px', zIndex: 5, pointerEvents: 'none' });
    frame.append(m);
  }
})()`;

async function shot(name: string, clip?: { x: number; y: number; width: number; height: number }) {
  await js(PRIVACY);
  await sleep(700);
  const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 85, ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
  writeFileSync(join(OUT, `${name}.jpg`), Buffer.from(r.data, 'base64'));
  console.log('capture :', name);
}
/** Rectangle d'un élément, agrandi d'une marge. */
async function rectOf(selector: string, pad = 0) {
  const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
  return r && { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + pad * 2, height: r.height + pad * 2 };
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://localhost:5173' });
await sleep(4000);

// 1. Éditeur : vue Montage, onglet Montage, à un beau moment de la course.
await click('Montage', '.tabs button');
// Vers 9 min du premier rush (en pleine course), au clavier : aucun risque de modifier le montage.
await key('ArrowRight', 'ArrowRight', 0, 108);
await sleep(3000);
await shot('editeur');

// 2. Onglet Calage.
await click('Calage', '.tabs button');
await shot('calage');

// 3. Onglet Image.
await click('Image', '.tabs button');
await shot('image');

// 4. Onglet Widgets (poignées de placement visibles).
await click('Widgets', '.tabs button');
await click('Placer les widgets');
await shot('widgets');
await click('Terminer');

// 5. Onglet Export.
await click('Export', '.tabs button');
await shot('export');

// 6. Versions.
await click('Montage', '.tabs button');
await click('Versions');
await sleep(800);
await shot('versions', (await rectOf('.modal.versions', 12)) ?? undefined);
await key('Escape', 'Escape');
await sleep(400);

// 7. Écran d'accueil et explorateur de dossiers.
await click('Changer de projet');
await sleep(800);
await shot('accueil', (await rectOf('.open-screen', 16)) ?? undefined);
await click('Parcourir');
await sleep(1200);
await shot('explorateur', (await rectOf('.modal.browser', 12)) ?? undefined);
await key('Escape', 'Escape');

// On revient sur le projet (le serveur l'a gardé ouvert).
ws.close();
chrome.kill();
