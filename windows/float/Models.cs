using System;
using System.Collections.Generic;

namespace IndexFloat
{
    /// <summary>一个指数在当前时点的全部展示所需字段。</summary>
    class IndexRow
    {
        public string Id;
        public string Name;
        public string Market;
        public double Dev60;
        public double Dev200;
        /// <summary>该看哪条均线：`dev60` / `dev200` / null（两侧都没标定水位）。</summary>
        public string Binding;
        /// <summary>binding 那条的偏离度 —— 行里显示的数字就是它。</summary>
        public double? BindingDev;
        public bool Actionable;
        /// <summary>down = 跌到低位，up = 涨到高位，null = 未触发。</summary>
        public string TriggeredSide;
        public string Source;
        public DateTime FetchedAtUtc;
        /// <summary>数据末日（YYYYMMDD），详情卡用。</summary>
        public string Date;

        public double BindDev
        {
            get { return BindingDev.HasValue ? BindingDev.Value : Dev200; }
        }

        /// <summary>排序键：按 |binding 偏离度| 降序，涨跌不分开。</summary>
        public double Magnitude
        {
            get { return Math.Abs(BindDev); }
        }
    }

    /// <summary>一次轮询拿到的整批数据。失败时 Rows 为 null、Error 非空。</summary>
    class FloatSnapshot
    {
        public List<IndexRow> Rows;
        public int ActionableCount;
        /// <summary>整批里最差的来源：snapshot &gt; cached &gt; live。</summary>
        public string WorstSource;
        /// <summary>整批里最早的一次抓取（最能代表「这批数据有多旧」）。</summary>
        public DateTime FetchedAtUtc;
        public string Error;
    }

    static class Fmt
    {
        /// <summary>
        /// 偏离度直接显示，不做价格换算 —— 与网页的「60 日偏离 / 200 日偏离」列逐字一致。
        ///
        /// v1 显示的是价格差 `(e^dev − 1)×100`（把 −30.84 显示成「低 27%」），代价是
        /// 同一个数在浮窗和网页上长得不一样、水位（−8%）与显示值对不上、而且涨跌不对称
        /// （+26.5% 与 −26.5% 对应的 dev 量级不同）。项目名、阈值、统计、API、排序键
        /// 用的都是 dev，浮窗没有理由另立一套。
        ///
        /// 正数带 `+`，与网页 `fmtPct` 一致；固定两位小数。
        /// </summary>
        public static string Dev(double dev)
        {
            return (dev > 0 ? "+" : "") + dev.ToString("0.00") + "%";
        }

        /// <summary>
        /// 亮态事件的值：方向词 + 绝对值。−35.89 → 「低 35.89%」。
        ///
        /// 为什么不用带符号的裸数字：亮态没有「200日偏离」这行列头，
        /// `创业板指 -35.89%` 会被读成「跌了 35.89%」（实际是低于均线 35.89 个对数点）。
        /// 方向交给词、数值取绝对值 —— 也避开了「低 -35.89%」这种双重否定。
        /// 规格第 6 节的亮态文案本来就是「恒生科技 低 23%」，这里是把它落回代码。
        /// </summary>
        public static string EventValue(double dev)
        {
            return (dev < 0 ? "低 " : "高 ") + Math.Abs(dev).ToString("0.00") + "%";
        }

        /// <summary>
        /// 均线口径的名字。与网页列名一致：「60日偏离」「200日偏离」。
        /// 不写「3 月 / 1 年」：交易日 60 天≈3 个月、200 天≈1 年，但指数每年交易日数会变，
        /// 写日数才是数据里真正用的那个值。
        /// </summary>
        public static string DevLabel(string binding)
        {
            return binding == "dev60" ? "60日偏离" : "200日偏离";
        }

        public static string Hhmm(DateTime utc)
        {
            return Beijing(utc).ToString("HH:mm");
        }

        public static string MonthDay(DateTime utc)
        {
            return Beijing(utc).ToString("MM-dd");
        }

        /// <summary>
        /// UTC → 北京时间。显式按 China Standard Time 转，不依赖本机时区设置 ——
        /// 站点踩过「拿到 UTC 直接当本地时间」的坑，差整整 8 小时且无从察觉。
        /// </summary>
        public static DateTime Beijing(DateTime utc)
        {
            try
            {
                TimeZoneInfo tz = TimeZoneInfo.FindSystemTimeZoneById("China Standard Time");
                return TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), tz);
            }
            catch (Exception)
            {
                return utc.AddHours(8);
            }
        }

        /// <summary>来源的展示元数据：文字标签 + 是否「旧」。</summary>
        public static string SourceLabel(string source)
        {
            if (source == "snapshot") return "快照";
            if (source == "cached") return "过期";
            return null;
        }
    }
}
