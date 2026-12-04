/// <reference types="vite/client" />
import {
  HeadContent,
  Link,
  Scripts,
  createRootRoute,
} from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { INDICES, MARKET_LABEL } from '~/lib/indices/registry'
import appCss from '~/styles/app.css?url'

/** 覆盖的市场名（去重，按注册表出现顺序），由注册表推导 */
const COVERED_MARKETS = [...new Set(INDICES.map((def) => MARKET_LABEL[def.market]))]

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      {
        title: '指数偏离度监控 · Deviation Monitor',
      },
      {
        name: 'description',
        content: `用 60 日 / 200 日均线的对数偏离度，量化${COVERED_MARKETS.join('、')}共 ${INDICES.length} 个主要指数的超买超卖位置与历史概率。`,
      },
      { name: 'color-scheme', content: 'light' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      {
        rel: 'icon',
        href:
          'data:image/svg+xml,' +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#17181a"/><path d="M5 21l6-7 5 4 6-9" fill="none" stroke="#fcfbf8" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="22" cy="9" r="2.6" fill="#a35a1c"/></svg>',
          ),
      },
    ],
  }),
  errorComponent: RootError,
  notFoundComponent: NotFound,
  shellComponent: RootDocument,
})

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="zh-CN">
      <head>
        <HeadContent />
      </head>
      <body className="bg-surface">
        {children}
        <Scripts />
      </body>
    </html>
  )
}

function RootError({ error }: ErrorComponentProps) {
  const message = error instanceof Error ? error.message : String(error)
  return (
    <div className="mx-auto max-w-[720px] px-5 py-24">
      <p className="label-xs">出错了</p>
      <h1 className="mt-2 text-xl font-semibold">页面无法加载</h1>
      <pre className="mt-4 overflow-x-auto rounded-lg border border-line bg-surface p-4 text-[12px] text-ink-2">
        {message}
      </pre>
      <Link
        to="/"
        className="mt-6 inline-block rounded-md bg-ink px-4 py-2 text-[13px] text-white"
      >
        回到总览
      </Link>
    </div>
  )
}

function NotFound() {
  return (
    <div className="mx-auto max-w-[720px] px-5 py-24">
      <p className="label-xs">404</p>
      <h1 className="mt-2 text-xl font-semibold">这里没有页面</h1>
      <Link
        to="/"
        className="mt-6 inline-block rounded-md bg-ink px-4 py-2 text-[13px] text-white"
      >
        回到总览
      </Link>
    </div>
  )
}
