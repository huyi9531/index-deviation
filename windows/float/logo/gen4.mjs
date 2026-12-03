// 第四轮：决赛四个，逐个尺寸级微调 + 真实环境模拟（任务栏 / 资源管理器 / 窗内）。
// 16px 用单独的一份几何（笔画 1.6、去掉细节），24+ 用基础几何 —— 这是图标设计的标准做法。
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const INK = '#12151a'
const FG = '#e9e7e2'
const AC = '#d08a2e'

const FINALS = [
  {
    id: 'delta',
    name: 'Δ 偏离',
    verdict: '推荐 · 最像「设计出来的」，16px 仍是一枚清楚的三角',
    note: 'Δ 是「差」的数学写法，正是 100×ln(收盘÷均线) 的意思。琥珀那条是水位线 —— 它压在哪里，就说明偏到了哪里。',
    art: `
      <path d="M8 2.7 L13.6 13.2 L2.4 13.2 Z" fill="none" stroke="${FG}" stroke-width="1.7" stroke-linejoin="round"/>
      <line x1="5" y1="9.9" x2="11" y2="9.9" stroke="${AC}" stroke-width="1.6" stroke-linecap="round"/>`,
    art16: `
      <path d="M8 2.5 L13.8 13.4 L2.2 13.4 Z" fill="none" stroke="${FG}" stroke-width="1.8" stroke-linejoin="round"/>
      <line x1="4.8" y1="10" x2="11.2" y2="10" stroke="${AC}" stroke-width="1.8" stroke-linecap="round"/>`,
  },
  {
    id: 'ring',
    name: '缺口环',
    verdict: '次选 · 最像「在盯着什么」，风险是读成加载圈',
    note: '环是常态范围，缺口是它的开口，点在缺口外面。缺点：转一下角度就变成 universal 的 loading spinner。',
    art: `
      <path d="M3.4 10.4 A4.9 4.9 0 1 1 12.6 10.4" fill="none" stroke="${FG}"
            stroke-width="1.9" stroke-linecap="round"/>
      <circle cx="8" cy="12.9" r="2" fill="${AC}"/>`,
    art16: `
      <path d="M3.2 10.2 A5 5 0 1 1 12.8 10.2" fill="none" stroke="${FG}"
            stroke-width="2" stroke-linecap="round"/>
      <circle cx="8" cy="13" r="2.1" fill="${AC}"/>`,
  },
  {
    id: 'band',
    name: '带外一点',
    verdict: '保守 · 最不容易出错，也最不容易被记住',
    note: '一条均值线，一颗掉在线下的点。零歧义，但 112px 下会显得空 —— 它更像一个 UI 图标，不像一个品牌。',
    art: `
      <line x1="2.4" y1="5.2" x2="13.6" y2="5.2" stroke="${FG}" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="8" cy="10.7" r="3" fill="${AC}"/>`,
    art16: `
      <line x1="2.2" y1="5" x2="13.8" y2="5" stroke="${FG}" stroke-width="1.9" stroke-linecap="round"/>
      <circle cx="8" cy="10.8" r="3.2" fill="${AC}"/>`,
  },
  {
    id: 'offset',
    name: '错位方块',
    verdict: '备选 · 「十个里有一个不对劲」讲得最直白',
    note: '四格里有一格被推出去并上色。语义直接，但方阵是通用图案（启动器/网格），辨识度靠琥珀那一格。',
    art: `
      <rect x="2.2" y="2.2" width="4.5" height="4.5" rx="1" fill="${FG}" opacity=".48"/>
      <rect x="9.3" y="2.2" width="4.5" height="4.5" rx="1" fill="${FG}" opacity=".48"/>
      <rect x="2.2" y="9.3" width="4.5" height="4.5" rx="1" fill="${FG}" opacity=".48"/>
      <rect x="9.7" y="9.7" width="5" height="5" rx="1.1" fill="${AC}"/>`,
    art16: `
      <rect x="2" y="2" width="4.8" height="4.8" rx="1" fill="${FG}" opacity=".5"/>
      <rect x="9.2" y="2" width="4.8" height="4.8" rx="1" fill="${FG}" opacity=".5"/>
      <rect x="2" y="9.2" width="4.8" height="4.8" rx="1" fill="${FG}" opacity=".5"/>
      <rect x="9.6" y="9.6" width="5.4" height="5.4" rx="1.2" fill="${AC}"/>`,
  },
]

const art = (m, px) => (px <= 16 && m.art16 ? m.art16 : m.art)

const tile = (m, px) =>
  `<svg viewBox="0 0 16 16" width="${px}" height="${px}"><rect width="16" height="16" rx="${
    px <= 16 ? 3 : 3.4
  }" fill="${INK}"/>${art(m, px)}</svg>`

const bloc = (m) => `
  <section class="bloc">
    <header><h2>${m.name}</h2><em>${m.verdict}</em><p>${m.note}</p></header>

    <div class="strip">
      ${[16, 20, 24, 32, 40, 48].map((s) => `<figure><figcaption>${s}</figcaption>${tile(m, s)}</figure>`).join('')}
      <figure class="big"><figcaption>256</figcaption>${tile(m, 128)}</figure>
    </div>

    <div class="envs">
      <div class="env">
        <figcaption>任务栏 · 深色</figcaption>
        <div class="taskbar dark">
          <i class="app"></i><i class="app"></i>${tile(m, 32)}<i class="app"></i>
        </div>
      </div>
      <div class="env">
        <figcaption>任务栏 · 浅色</figcaption>
        <div class="taskbar light">
          <i class="app"></i><i class="app"></i>${tile(m, 32)}<i class="app"></i>
        </div>
      </div>
      <div class="env">
        <figcaption>资源管理器 · 32px 列表</figcaption>
        <div class="explorer">
          <div class="filerow">${tile(m, 32)}<div><b>IndexFloat.exe</b><span>应用程序 · 84 KB</span></div></div>
          <div class="filerow ghost"><i class="ph"></i><div><b>float-spec.md</b><span>Markdown 文件</span></div></div>
        </div>
      </div>
      <div class="env">
        <figcaption>浮窗暗态 40×24（单色，不带底板）</figcaption>
        <div class="pillrow">
          <div class="pill"><svg viewBox="0 0 16 16" width="16" height="16">${art(m, 16)}</svg></div>
          <div class="pill"><svg viewBox="0 0 16 16" width="24" height="24">${art(m, 16)}</svg></div>
        </div>
      </div>
    </div>
  </section>`

const html = `<!doctype html><meta charset="utf-8"><title>IndexFloat LOGO · 决赛</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:36px 40px 56px;background:#0a0c0e;color:#d8d6d1;
       font:13px/1.55 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}
  h1{font-size:19px;margin:0 0 3px;color:#f2f0eb;font-weight:600}
  .sub{color:#7f838a;font-size:11.5px;margin-bottom:8px}
  .bloc{padding:26px 0 10px;border-top:1px solid #1c2024}
  .bloc header{display:grid;grid-template-columns:220px 300px 1fr;align-items:baseline;gap:18px;margin-bottom:16px}
  .bloc h2{font-size:15px;margin:0;color:#f0eee9;font-weight:600}
  .bloc em{font-style:normal;font-size:11px;color:#b98a45}
  .bloc p{margin:0;font-size:10.5px;color:#6f747c;line-height:1.6}
  .strip{display:flex;align-items:flex-end;gap:20px;margin-bottom:16px}
  .strip figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:6px}
  .strip .big{margin-left:12px}
  figcaption{font-size:9px;color:#5d6169;letter-spacing:.05em}
  .envs{display:grid;grid-template-columns:repeat(4,1fr);gap:16px}
  .env figcaption{display:block;margin-bottom:7px}
  .taskbar{display:flex;align-items:center;gap:6px;height:44px;padding:0 10px;border-radius:7px}
  .taskbar.dark{background:#1c1e21}.taskbar.light{background:#eef0ec}
  .taskbar .app{width:32px;height:32px;border-radius:6px;display:block}
  .taskbar.dark .app{background:#2c2f34}
  .taskbar.light .app{background:#d8dbd6}
  .explorer{background:#16181b;border:1px solid #23262b;border-radius:7px;padding:6px}
  .filerow{display:flex;align-items:center;gap:9px;padding:4px 6px;border-radius:5px}
  .filerow b{display:block;font-size:11px;color:#dfdcd6;font-weight:500}
  .filerow span{display:block;font-size:9.5px;color:#6f747c}
  .filerow.ghost{opacity:.45}
  .ph{width:32px;height:32px;border-radius:4px;background:#2a2d32;display:block}
  .pillrow{display:flex;align-items:center;gap:10px}
  .pill{height:24px;border-radius:5px;background:#0d0f11;border:1px solid #191d21;
        display:flex;align-items:center;justify-content:center;padding:0 12px}
</style>
<h1>IndexFloat LOGO · 决赛四个</h1>
<div class="sub">16px 单独调过笔画（不是同一张图硬缩）· 每个都放进任务栏 / 资源管理器 / 浮窗暗态里看</div>
${FINALS.map(bloc).join('')}
`
writeFileSync(join(here, 'sheet4.html'), html, 'utf8')
console.log('sheet4.html')
