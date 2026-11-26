// 從 docs/mockups/animations.html 取出「定案」的動畫 CSS 和產生球的程式，做成測試頁 anim.html
// 這樣測的就是定案的版本，數值完全不改；排隊氣泡的 CSS 取自 懸浮球-04-狀態對應.html
const fs = require('node:fs');
const path = require('node:path');
const M = path.join(__dirname, '../../docs/mockups');
const A = fs.readFileSync(path.join(M, 'animations.html'), 'utf8');
const Q = fs.readFileSync(path.join(M, '懸浮球-04-狀態對應.html'), 'utf8');

const css = A.slice(A.indexOf('<style>') + 7, A.indexOf('</style>'));
const lines = A.split('\n');
const from = lines.findIndex((l) => l.startsWith('const C=40'));
const to = lines.findIndex((l) => l.startsWith('const ROWS=['));
const helpers = lines.slice(from, to).join('\n');
const bot = lines.find((l) => l.startsWith('const bot=(cls,fx,face'));
// 排隊氣泡：從 @property 那行到「取消排隊」的註解之前
const qs = Q.indexOf('/* 排隊中的提問氣泡'), qe = Q.indexOf('/* 取消排隊');
const qcss = Q.slice(qs, qe);
if (!css || from < 0 || to < 0 || !bot || qs < 0 || qe < 0) throw new Error('找不到要取出的內容');

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>技術驗證 #7</title>
<style>
${css}
/* ---- 排隊氣泡（懸浮球-04-狀態對應.html，數值不改） ---- */
${qcss}
.bb{background:var(--surface);border:1px solid var(--line);border-radius:14px 14px 6px 14px;padding:6px 12px;font-size:13px}
/* ---- 測試頁本身（只為了在透明視窗裡擺放） ---- */
html,body{margin:0!important;padding:0!important;background:transparent!important;overflow:hidden}
#stage{position:absolute;left:110px;top:90px}
#mini{position:absolute;left:126px;top:106px;zoom:.6}
#queue{position:absolute;right:16px;top:20px;width:260px;display:flex;flex-direction:column}
</style></head>
<body>
<div id="stage"></div><div id="mini"></div><div id="queue"></div>
<script>
${helpers}
${bot}
/* 10 種狀態（跟 animations.html 的 ROWS 一樣的 class 和特效） */
const STATES = {
  'idle 待機': ['idle-a', ''],
  'typ 輸入中（紙飛機）': ['typ', PLANE],
  'work 工作中': ['work work-a', drops()],
  'conf 等待確認': ['conf conf-a', mark('q','?')],
  'done 完成（墨鏡）': ['done done-a', starsAt(SGSTAR,.12), SG],
  'err 失敗': ['err err-a', lines(11,.12)],
  'alert 提醒到點': ['alert alert-a', mark('x','!')],
  'drag 吸入檔案': ['drag drag-b', suck()+doc()],
  'rej 不支援檔案': ['rej rej-a', ''],
  'show 出現': ['show-b', ''],
};
const { ipcRenderer } = require('electron');
function show(name) {
  document.getElementById('stage').innerHTML = ''; document.getElementById('mini').innerHTML = ''; document.getElementById('queue').innerHTML = '';
  if (name === 'mini 小面板的紙飛機（48px）') document.getElementById('mini').innerHTML = bot('typ', PLANE);
  else if (name === 'queue 排隊氣泡（邊緣 loading）') document.getElementById('queue').innerHTML = '<div class="qwrap wait"><div class="bb"><span class="tx">順便列出最大的 5 個檔案</span></div></div>';
  else if (name === 'all 全部同時（壓力測試）') { document.getElementById('stage').innerHTML = bot('typ', PLANE); document.getElementById('queue').innerHTML = '<div class="qwrap wait"><div class="bb"><span class="tx">排隊中</span></div></div>'; }
  else { const s = STATES[name]; document.getElementById('stage').innerHTML = bot(s[0], s[1], s[2] || ''); }
}
/* 用 requestAnimationFrame 量每秒畫面數和卡頓 */
function measure(ms) {
  return new Promise((res) => {
    const t = []; const t0 = performance.now();
    const f = (now) => { t.push(now); if (now - t0 < ms) requestAnimationFrame(f); else {
      const d = t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b);
      res({ fps: +(d.length / ((t[t.length - 1] - t[0]) / 1000)).toFixed(1), p95: +d[Math.floor(d.length * .95)].toFixed(1), max: +d[d.length - 1].toFixed(1), 超過33毫秒: d.filter((x) => x > 33).length });
    } };
    requestAnimationFrame(f);
  });
}
ipcRenderer.on('show', (_e, n) => show(n));
ipcRenderer.handle = null;
ipcRenderer.on('measure', async (_e, ms) => ipcRenderer.send('measured', await measure(ms)));
window.NAMES = Object.keys(STATES).concat(['mini 小面板的紙飛機（48px）', 'queue 排隊氣泡（邊緣 loading）', 'all 全部同時（壓力測試）']);
ipcRenderer.send('ready', window.NAMES);
</script>
</body></html>`;
fs.writeFileSync(path.join(__dirname, 'anim.html'), html);
console.log('anim.html 產生好了');
