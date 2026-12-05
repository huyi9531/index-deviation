/**
 * 站点 logo = 桌面浮窗的 exe 图标（温度计）。
 *
 * 为什么是温度计：产品自己的分档词表就是 cold / cool / neutral / warm / hot，
 * 温度计是这张词表的实物版；而且它躲开了「炒股 App 都画仪表盘」那个平均值。
 * 四个物象做过实机对比（仪表 50px 太挤、牛头只代表涨、天平细线糊成一团），
 * 结论写在 `windows/float/make-logo.py` 与 `.agents/ledger.md`。
 *
 * ⚠️ 几何与配色**照抄** `windows/float/make-logo.py` 的 256 单位网格
 * （TUBE_W 52 / BULB_R 46 / CORE_R 30 / MARK_SCALE 0.92 …）。
 * exe 图标以那份脚本为准，改任何一个数都要两边一起改 —— 否则任务栏和浏览器标签
 * 会变成两个 logo，而这种漂移不会报错，只会慢慢变得不像同一件东西。
 *
 * 用 SVG 而不是把 .ico 转成 png：矢量在 16px / 20px 上都比降采样位图干净
 *（make-logo.py 里头那段超采样就是为了救这几档），而且顶栏与 favicon
 * 可以共用**同一份字符串**，不会再分成两套。
 */

/** 256 单位网格，MARK_SCALE = 0.92，数值与 make-logo.py 的 draw() 一一对应。 */
export const LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">' +
  '<rect width="256" height="256" rx="56" fill="#12151a"/>' +
  // 玻璃：先管后球，球盖住接缝（与 Pillow 那边的顺序一致）
  '<rect x="104.08" y="33.24" width="47.84" height="147.2" rx="23.92" fill="#efece4"/>' +
  '<circle cx="128" cy="180.44" r="42.32" fill="#efece4"/>' +
  // 水银：管芯 + 球芯
  '<rect x="116.04" y="103.16" width="23.92" height="77.28" rx="13.8" fill="#d08a2e"/>' +
  '<circle cx="128" cy="180.44" r="27.6" fill="#d08a2e"/>' +
  '</svg>'

/** favicon 用的 data URI，与顶栏同一个字符串。 */
export const LOGO_DATA_URI = `data:image/svg+xml,${encodeURIComponent(LOGO_SVG)}`

export function Logo({ className = '' }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      // 常量字符串，不含任何外部输入；共用一份标记才不会出现「顶栏与 favicon 不一致」。
      dangerouslySetInnerHTML={{ __html: LOGO_SVG }}
      className={`inline-block shrink-0 [&>svg]:block [&>svg]:h-full [&>svg]:w-full ${className}`}
    />
  )
}
