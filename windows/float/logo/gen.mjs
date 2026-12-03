// LOGO 方案稿生成器：把 8 个方向的标记渲成一张对比表（真实像素尺寸）。
//   node windows/float/logo/gen.mjs   -> logo/sheet.html
// 之后用 Chrome 截图成 sheet.png 看效果；选定后由 make-ico.mjs 出 .ico。
//
// 设计约束（都是硬约束，不是审美偏好）：
//   · 16px 必须能认出 —— 元素不超过 2 个，笔画 ≥2.4/32 格，不用外发光/渐变/细线
//   · 同一条路径要同时充当 exe 图标与窗内暗态标记（def 只有一个来源）
//   · 深底浅标记：浮窗是暗驾驶舱，图标也必须能压在深色任务栏上
//   · 三色封顶：底色 / 主体 / 一个琥珀强调。红涨绿跌是**行情**语义，不进 LOGO

import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

const INK = '#12151a'   // 底板（比浮窗的 #0d0f11 亮一档，免得在深色任务栏上糊成一片）
const FG = '#e9e7e2'    // 主体
const AC = '#d08a2e'    // 强调（琥珀；#a85e06 在深底上太闷）

// ── 8 个方向 ────────────────────────────────────────────────────────────────
// 每条 SVG 都按 viewBox="0 0 32 32" 写，坐标是「格」，与最终像素无关。
const MARKS = [
  {
    id: 'deviation',
    name: '01 偏离带',
    note: '一条均值线，一块掉到线下的方块。两元素、零细节，16px 最稳。',
    svg: `
      <line x1="4" y1="11.5" x2="28" y2="11.5" stroke="${FG}" stroke-width="2.6" stroke-linecap="round"/>
      <rect x="11.5" y="19" width="9" height="9" rx="2.4" fill="${AC}"/>`,
  },
  {
    id: 'three-dots',
    name: '02 三点偏离',
    note: '多个指数围着一根线，各自偏离不同。信息更全，但小尺寸要靠间距撑。',
    svg: `
      <line x1="3" y1="16" x2="29" y2="16" stroke="${FG}" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="9" cy="9.5" r="2.5" fill="${FG}"/>
      <circle cx="16.5" cy="23.5" r="2.9" fill="${AC}"/>
      <circle cx="24" cy="8.5" r="2.2" fill="${FG}" opacity=".55"/>`,
  },
  {
    id: 'arc',
    name: '03 简仪表',
    note: '只留一段弧 + 一个刻度点。同一语义（仪表）的极简版，与旧稿最连续。',
    svg: `
      <path d="M6 24 A11 11 0 0 1 26 24" fill="none" stroke="${FG}" stroke-width="3" stroke-linecap="round"/>
      <circle cx="16" cy="24.4" r="2.6" fill="${AC}"/>`,
  },
  {
    id: 'bracket',
    name: '04 标尺',
    note: '一根竖尺 + 三道刻度，中间那道被推出去。像「量偏离」的工具。',
    svg: `
      <line x1="11" y1="5" x2="11" y2="27" stroke="${FG}" stroke-width="2.4" stroke-linecap="round"/>
      <line x1="11" y1="7" x2="17" y2="7" stroke="${FG}" stroke-width="2.2" stroke-linecap="round"/>
      <line x1="11" y1="25" x2="17" y2="25" stroke="${FG}" stroke-width="2.2" stroke-linecap="round"/>
      <line x1="11" y1="16" x2="25" y2="16" stroke="${AC}" stroke-width="3" stroke-linecap="round"/>`,
  },
  {
    id: 'spread',
    name: '05 上下张',
    note: '一根线，上下两个箭头。对称、最有体量感，但方向语义偏「波动」不偏「偏离」。',
    svg: `
      <line x1="4" y1="16" x2="28" y2="16" stroke="${FG}" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M16 4.5 L21 11 L11 11 Z" fill="${AC}"/>
      <path d="M16 27.5 L11 21 L21 21 Z" fill="${AC}"/>`,
  },
  {
    id: 'step',
    name: '06 阶梯',
    note: '三级台阶一路往下 —— 走势本身。像「跌幅」，不太像「偏离度」。',
    svg: `
      <path d="M5 9 H12 V16 H19 V23 H27" fill="none" stroke="${FG}" stroke-width="2.8"
            stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="4" y1="16" x2="28" y2="16" stroke="${AC}" stroke-width="1.8"
            stroke-dasharray="3 3" stroke-linecap="round"/>`,
  },
  {
    id: 'escape',
    name: '07 射离',
    note: '从线上斜射出去、带箭头。动势最强，16px 下箭头芯容易糊。',
    svg: `
      <line x1="4" y1="27" x2="28" y2="27" stroke="${FG}" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M8 23 L22 8" stroke="${AC}" stroke-width="3" stroke-linecap="round"/>
      <path d="M15 6.5 L24 5 L24.5 14 Z" fill="${AC}"/>`,
  },
  {
    id: 'cross',
    name: '08 越线',
    note: '一条均值线被曲线穿过，穿出去那段是琥珀。语义最准，小尺寸却最吃亏。',
    svg: `
      <line x1="3.5" y1="16" x2="28.5" y2="16" stroke="${FG}" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M5 20 L11 9 L18 22 L26 11" fill="none" stroke="${FG}" stroke-width="2.6"
            stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="11" cy="9" r="2.3" fill="${AC}"/>`,
  },
]

const tile = (m, size) =>
  `<svg viewBox="0 0 32 32" width="${size}" height="${size}" aria-label="${m.name}">` +
  `<rect width="32" height="32" rx="7" fill="${INK}"/>${m.svg}</svg>`

// 窗内暗态标记：没有底板，只有标记本身（浮窗自己画深色底）
const bare = (m, size) =>
  `<svg viewBox="0 0 32 32" width="${size}" height="${size}">${m.svg}</svg>`

const cell = (m) => `
  <section class="row">
    <div class="label">
      <b>${m.name}</b>
      <span>${m.note}</span>
    </div>
    <div class="sizes">
      <figure><figcaption>16</figcaption>${tile(m, 16)}</figure>
      <figure><figcaption>24</figcaption>${tile(m, 24)}</figure>
      <figure><figcaption>32</figcaption>${tile(m, 32)}</figure>
      <figure><figcaption>48</figcaption>${tile(m, 48)}</figure>
      <figure><figcaption>128</figcaption>${tile(m, 128)}</figure>
    </div>
    <div class="zoom"><figcaption>16px ×8</figcaption>${zoom(m)}</div>
    <div class="bare"><figcaption>窗内 16px（无底板）</figcaption>
      <div class="darkbox">${bare(m, 16)}</div>
      <div class="darkbox">${bare(m, 24)}</div>
    </div>
  </section>`

// 16px 的标记用 SVG 的 shape-rendering + 放大看：直接画 16px 再 scale(8)，看的是真像素
function zoom(m) {
  return `<div class="canvas zoom8"><svg viewBox="0 0 32 32" width="16" height="16">` +
    `<rect width="32" height="32" rx="7" fill="${INK}"/>${m.svg}</svg></div>`
}

const html = `<!doctype html>
<meta charset="utf-8">
<title>IndexFloat LOGO 方案</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 40px 44px 56px;
    background: #0a0c0e; color: #d8d6d1;
    font: 13px/1.55 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
  }
  h1 { font-size: 19px; font-weight: 600; margin: 0 0 4px; color: #f2f0eb; letter-spacing: .01em; }
  .sub { color: #7f838a; font-size: 12px; margin-bottom: 30px; }
  .row {
    display: grid; grid-template-columns: 250px auto 150px 200px;
    align-items: center; gap: 26px;
    padding: 18px 0; border-top: 1px solid #1c2024;
  }
  .label b { display: block; font-size: 13.5px; color: #f0eee9; margin-bottom: 3px; }
  .label span { color: #767b83; font-size: 11.5px; line-height: 1.6; }
  .sizes { display: flex; align-items: flex-end; gap: 18px; }
  figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 7px; }
  figcaption { font-size: 10px; color: #5d6169; letter-spacing: .04em; }
  .zoom figcaption, .bare figcaption { margin-bottom: 7px; text-align: left; }
  .zoom8 { line-height: 0; image-rendering: pixelated; }
  .zoom8 svg { transform: scale(8); transform-origin: 0 0; }
  .canvas { width: 128px; height: 128px; overflow: hidden;
            background: #0a0c0e; border: 1px solid #1c2024; }
  .bare { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
  .bare figcaption { flex-basis: 100%; }
  .darkbox { width: 40px; height: 24px; border-radius: 5px; background: #0d0f11;
             border: 1px solid #191d21; display: flex; align-items: center; justify-content: center; }
  .lightstrip { margin-top: 34px; padding: 20px 24px; background: #eef0ec; border-radius: 10px; }
  .lightstrip h2 { font-size: 12px; color: #5a5f58; margin: 0 0 14px; font-weight: 600; }
  .lightstrip .sizes { gap: 22px; }
  .lightstrip figcaption { color: #8b8f88; }
</style>
<h1>IndexFloat LOGO · 8 个方向</h1>
<div class="sub">同一套 32 格矢量路径，同时当 exe 图标与窗内暗态标记 · 看 16/24/32 像素下还认不认得出来</div>
${MARKS.map(cell).join('\n')}
<div class="lightstrip">
  <h2>浅色环境（资源管理器 / 浅色任务栏）：深底板是唯一能保证看得见的做法</h2>
  <div class="sizes">
    ${MARKS.map((m) => `<figure><figcaption>${m.name.slice(0, 2)}</figcaption>${tile(m, 32)}</figure>`).join('')}
  </div>
</div>
`

writeFileSync(join(here, 'sheet.html'), html, 'utf8')
console.log('sheet.html 已生成（' + MARKS.length + ' 个方向）')
