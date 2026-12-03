// 第二轮：全部画在 16 格网格上（整数/半整数坐标 + 整数笔画），16px 输出才是硬的。
//   · 16 格 = 16px 时 1 格恰 1 像素，笔画 1.5/2 格 = 1.5/2 像素，不糊
//   · 24/32/48 由同一路径放大，抗锯齿自然
//   node windows/float/logo/gen2.mjs
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const INK = '#12151a'
const FG = '#e9e7e2'
const AC = '#d08a2e'

// 每个标记：body 是「窗内标记」（只有图形），外加可选的 mono（单色版，窗内用）
const MARKS = [
  {
    id: 'band-dot',
    name: 'A 带外一点',
    note: '上沿一条线，点掉在它下面。最像「指标跌出常态带」。',
    body: `
      <line x1="2.5" y1="5" x2="13.5" y2="5" stroke="${FG}" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="8" cy="11" r="2.7" fill="${AC}"/>`,
  },
  {
    id: 'band-pair',
    name: 'B 带宽 + 越出点',
    note: '上下两条线夹出一条常态带，点在带外。语义最完整，但两条线在 16px 会抢。',
    body: `
      <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" stroke="${FG}" stroke-width="1.3" stroke-linecap="round"/>
      <line x1="2.5" y1="8" x2="13.5" y2="8" stroke="${FG}" stroke-width="1.3" stroke-linecap="round" opacity=".5"/>
      <circle cx="8" cy="12.6" r="2.5" fill="${AC}"/>`,
  },
  {
    id: 'plumb',
    name: 'C 铅垂',
    note: '一条线，下面挂一根琥珀竖条 + 小方块。像用尺量「离了多远」。',
    body: `
      <line x1="2.5" y1="3.6" x2="13.5" y2="3.6" stroke="${FG}" stroke-width="1.6" stroke-linecap="round"/>
      <rect x="7.1" y="6.2" width="1.8" height="4.2" fill="${AC}"/>
      <rect x="5.9" y="11" width="4.2" height="2.4" rx="0.7" fill="${AC}"/>`,
  },
  {
    id: 'ring-gap',
    name: 'D 缺口环',
    note: '一个环在下方开口，点正从缺口掉出去。最耐看，也最容易认成加载圈。',
    body: `
      <path d="M3.9 11.8 A5.3 5.3 0 1 1 12.1 11.8" fill="none" stroke="${FG}"
            stroke-width="1.8" stroke-linecap="round"/>
      <circle cx="8" cy="13.2" r="2.1" fill="${AC}"/>`,
  },
  {
    id: 'arc-needle',
    name: 'E 表针',
    note: '弧 + 一根指针（不是圆点）。比第一轮的点更像仪表，不像笑脸。',
    body: `
      <path d="M3.6 11.4 A5.6 5.6 0 0 1 12.4 11.4" fill="none" stroke="${FG}"
            stroke-width="1.7" stroke-linecap="round"/>
      <line x1="8" y1="11.6" x2="10.6" y2="6.6" stroke="${AC}" stroke-width="1.5" stroke-linecap="round"/>`,
  },
  {
    id: 'stack',
    name: 'F 三档',
    note: '三条横杠，只有一条被推出去并上色。多指数里「有一个不对劲」。',
    body: `
      <line x1="2.5" y1="4.2" x2="13.5" y2="4.2" stroke="${FG}" stroke-width="1.5" stroke-linecap="round" opacity=".45"/>
      <line x1="2.5" y1="8" x2="10.4" y2="8" stroke="${AC}" stroke-width="2" stroke-linecap="round"/>
      <line x1="2.5" y1="11.8" x2="13.5" y2="11.8" stroke="${FG}" stroke-width="1.5" stroke-linecap="round" opacity=".45"/>`,
  },
  {
    id: 'lamp',
    name: 'G 亮点',
    note: '什么都没有，只有一颗亮着的点。最极简（「平时暗，有事才亮」），也最不像工具。',
    body: `
      <circle cx="8" cy="8" r="3.4" fill="${AC}"/>`,
  },
  {
    id: 'spread',
    name: 'H 上下张（一轮保留）',
    note: '第一轮里最扛小尺寸的一个，按 16 格重画后的样子。',
    body: `
      <line x1="2.2" y1="8" x2="13.8" y2="8" stroke="${FG}" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M8 2.6 L10.6 6.2 L5.4 6.2 Z" fill="${AC}"/>
      <path d="M8 13.4 L5.4 9.8 L10.6 9.8 Z" fill="${AC}"/>`,
  },
]

const tile = (m, px, ink = INK) =>
  `<svg viewBox="0 0 16 16" width="${px}" height="${px}"><rect width="16" height="16" rx="3.4" fill="${ink}"/>${m.body}</svg>`

// 单色版（窗内暗态用：浮窗的标记是浅灰，不能带彩色）
const mono = (m, px) => `<svg viewBox="0 0 16 16" width="${px}" height="${px}">${m.body}</svg>`

const row = (m) => `
  <section class="row">
    <div class="label"><b>${m.name}</b><span>${m.note}</span></div>
    <div class="sizes">
      ${[16, 24, 32, 48].map((s) => `<figure><figcaption>${s}</figcaption>${tile(m, s)}</figure>`).join('')}
      <figure><figcaption>128</figcaption>${tile(m, 128)}</figure>
    </div>
    <figure class="zoom"><figcaption>16px ×9 真像素</figcaption>
      <div class="z9">${tile(m, 16)}</div></figure>
    <div class="ctx">
      <div class="ctxrow"><span>任务栏 深</span><div class="bar dark">${tile(m, 16)}<i></i>${tile(m, 16)}</div></div>
      <div class="ctxrow"><span>任务栏 浅</span><div class="bar light">${tile(m, 16)}<i></i>${tile(m, 16)}</div></div>
      <div class="ctxrow"><span>窗内 40×24</span><div class="pill">${mono(m, 16)}</div></div>
    </div>
  </section>`

const html = `<!doctype html><meta charset="utf-8"><title>IndexFloat LOGO · 第二轮</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:36px 40px 52px;background:#0a0c0e;color:#d8d6d1;
       font:13px/1.55 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}
  h1{font-size:18px;margin:0 0 4px;color:#f2f0eb;font-weight:600}
  .sub{color:#7f838a;font-size:11.5px;margin-bottom:24px}
  .row{display:grid;grid-template-columns:230px auto 150px 210px;align-items:center;gap:24px;
       padding:16px 0;border-top:1px solid #1c2024}
  .label b{display:block;font-size:13px;color:#f0eee9;margin-bottom:3px}
  .label span{color:#767b83;font-size:11px;line-height:1.55}
  .sizes{display:flex;align-items:flex-end;gap:16px}
  figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:6px}
  figcaption{font-size:9.5px;color:#5d6169;letter-spacing:.04em}
  .zoom figcaption{align-self:flex-start}
  .z9{width:144px;height:144px;overflow:hidden;image-rendering:pixelated;line-height:0;background:#0a0c0e}
  .z9 svg{transform:scale(9);transform-origin:0 0}
  .ctx{display:flex;flex-direction:column;gap:6px}
  .ctxrow{display:flex;align-items:center;gap:8px}
  .ctxrow span{font-size:9.5px;color:#5d6169;width:58px;flex:none}
  .bar{display:flex;align-items:center;gap:10px;padding:4px 8px;border-radius:4px;flex:1}
  .bar.dark{background:#1b1d20}
  .bar.light{background:#f0f1ee}
  .bar i{width:14px;height:14px;border-radius:3px;background:#3a3d42;display:block}
  .bar.light i{background:#4a4d52}
  .pill{width:40px;height:24px;border-radius:5px;background:#0d0f11;border:1px solid #191d21;
        display:flex;align-items:center;justify-content:center}
</style>
<h1>IndexFloat LOGO · 第二轮（16 格网格）</h1>
<div class="sub">全部按 16 单位网格重画：16px 时 1 格 = 1 像素，笔画 1.5/2 像素 · 右列是任务栏与窗内的真环境</div>
${MARKS.map(row).join('')}
`
writeFileSync(join(here, 'sheet2.html'), html, 'utf8')
console.log('sheet2.html 已生成')
