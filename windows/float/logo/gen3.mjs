// 第三轮：换思路 —— 不是「哪个通用符号塞得进 16px」，而是「哪个形状只属于这个产品」。
// 全部 16 格网格；每格 1 像素 @16px；笔画 1.4~1.7 格。
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const INK = '#12151a'
const FG = '#e9e7e2'
const AC = '#d08a2e'

const MARKS = [
  {
    id: 'delta',
    name: '1 Δ 偏离',
    tag: '符号',
    note: 'Δ 就是「差」。三角形是 16px 下最不容易糊的形状之一，再给它一根琥珀水位线。',
    body: `
      <path d="M8 2.9 L13.5 13.1 L2.5 13.1 Z" fill="none" stroke="${FG}" stroke-width="1.6" stroke-linejoin="round"/>
      <line x1="4.7" y1="9.6" x2="11.3" y2="9.6" stroke="${AC}" stroke-width="1.5" stroke-linecap="round"/>`,
  },
  {
    id: 'sag',
    name: '2 弦下垂',
    tag: '张力',
    note: '两端锚在均值线上，中间被重量拉下去。没有第二个金融图标长这样。',
    body: `
      <line x1="2.2" y1="4.6" x2="13.8" y2="4.6" stroke="${FG}" stroke-width="1.2" stroke-linecap="round" opacity=".55"/>
      <path d="M3.4 4.6 Q8 12.4 12.6 4.6" fill="none" stroke="${FG}" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="8" cy="10.2" r="1.9" fill="${AC}"/>`,
  },
  {
    id: 'ring-gap',
    name: '3 缺口环',
    tag: '监视',
    note: '环在下方开口，点掉出去。第二轮的存活者，这次把缺口加宽、点压实。',
    body: `
      <path d="M3.2 10.6 A5.2 5.2 0 1 1 12.8 10.6" fill="none" stroke="${FG}"
            stroke-width="1.8" stroke-linecap="round"/>
      <circle cx="8" cy="13.1" r="2" fill="${AC}"/>`,
  },
  {
    id: 'band-dot',
    name: '4 带外一点',
    tag: '基线',
    note: '第二轮里最干净的一个：一条线 + 一颗掉在下面的点。最不像任何现成图标。',
    body: `
      <line x1="2.6" y1="5.4" x2="13.4" y2="5.4" stroke="${FG}" stroke-width="1.5" stroke-linecap="round"/>
      <circle cx="8" cy="10.9" r="2.9" fill="${AC}"/>`,
  },
  {
    id: 'offset',
    name: '5 错位方块',
    tag: '越界',
    note: '四格里有一格被推了出去并上色 —— 「十个里面有一个不对劲」。16px 下是四个实心块。',
    body: `
      <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1" fill="${FG}" opacity=".5"/>
      <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1" fill="${FG}" opacity=".5"/>
      <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1" fill="${FG}" opacity=".5"/>
      <rect x="9.6" y="9.6" width="5" height="5" rx="1.1" fill="${AC}"/>`,
  },
  {
    id: 'stack',
    name: '6 三档',
    tag: '多标的',
    note: '三条横杠，只有一条被推出去并上色。最像「列表」，辨识度高但个性最弱。',
    body: `
      <line x1="2.4" y1="4" x2="13.6" y2="4" stroke="${FG}" stroke-width="1.4" stroke-linecap="round" opacity=".42"/>
      <line x1="2.4" y1="8" x2="10.2" y2="8" stroke="${AC}" stroke-width="2" stroke-linecap="round"/>
      <line x1="2.4" y1="12" x2="13.6" y2="12" stroke="${FG}" stroke-width="1.4" stroke-linecap="round" opacity=".42"/>`,
  },
]

const tile = (m, px) =>
  `<svg viewBox="0 0 16 16" width="${px}" height="${px}"><rect width="16" height="16" rx="3.4" fill="${INK}"/>${m.body}</svg>`

const row = (m) => `
  <section class="row">
    <div class="label"><b>${m.name}</b><em>${m.tag}</em><span>${m.note}</span></div>
    <div class="sizes">
      ${[16, 24, 32, 48].map((s) => `<figure><figcaption>${s}</figcaption>${tile(m, s)}</figure>`).join('')}
    </div>
    <div class="z8">${tile(m, 16)}</div>
    <div class="hero">${tile(m, 112)}</div>
    <div class="ctx">
      <div class="bar dark">${tile(m, 16)}<i></i><i></i><span>${tile(m, 24)}</span></div>
      <div class="bar light">${tile(m, 16)}<i></i><i></i><span>${tile(m, 24)}</span></div>
      <div class="pill">${tile(m, 16)}</div>
    </div>
  </section>`

const html = `<!doctype html><meta charset="utf-8"><title>IndexFloat LOGO · 第三轮</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:34px 38px 50px;background:#0a0c0e;color:#d8d6d1;
       font:13px/1.55 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}
  h1{font-size:18px;margin:0 0 4px;color:#f2f0eb;font-weight:600}
  .sub{color:#7f838a;font-size:11.5px;margin-bottom:22px}
  .row{display:grid;grid-template-columns:232px 208px 148px 122px 176px;align-items:center;gap:22px;
       padding:15px 0;border-top:1px solid #1c2024}
  .label b{display:block;font-size:13px;color:#f0eee9}
  .label em{display:inline-block;font-style:normal;font-size:9.5px;color:#8a6a3a;
            border:1px solid #3a2f22;border-radius:3px;padding:0 4px;margin:3px 0 4px}
  .label span{display:block;color:#71767e;font-size:10.5px;line-height:1.5}
  .sizes{display:flex;align-items:flex-end;gap:16px}
  figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:6px}
  figcaption{font-size:9px;color:#5d6169;letter-spacing:.04em}
  .z8{width:128px;height:128px;overflow:hidden;image-rendering:pixelated;line-height:0}
  .z8 svg{transform:scale(8);transform-origin:0 0}
  .ctx{display:flex;flex-direction:column;gap:5px}
  .bar{display:flex;align-items:center;gap:9px;padding:3px 7px;border-radius:4px}
  .bar.dark{background:#1b1d20}.bar.light{background:#f0f1ee}
  .bar i{width:13px;height:13px;border-radius:3px;background:#3a3d42;display:block}
  .bar.light i{background:#5a5d62}
  .bar span{line-height:0}
  .pill{width:40px;height:24px;border-radius:5px;background:#0d0f11;border:1px solid #191d21;
        display:flex;align-items:center;justify-content:center}
</style>
<h1>IndexFloat LOGO · 第三轮</h1>
<div class="sub">左起：16/24/32/48 真实尺寸 · 16px 放大 8 倍看像素 · 112 整体观感 · 任务栏深/浅 + 窗内 40×24</div>
${MARKS.map(row).join('')}
`
writeFileSync(join(here, 'sheet3.html'), html, 'utf8')
console.log('sheet3.html')
