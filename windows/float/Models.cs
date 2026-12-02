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
        /// 对数偏离度 → 价格差百分比。
        /// dev = 100·ln(收盘/均价) ⇒ 价格差% = (e^(dev/100) − 1)·100。
        /// 直接把 dev 当百分比会把幅度说大：−17.3 实际是 −15.9%。
        /// </summary>
        public static double PctFromDev(double dev)
        {
            return (Math.Exp(dev / 100.0) - 1.0) * 100.0;
        }

        /// <summary>`高 12%` / `低 11%` / `低 0.40%`（|值| ≥ 1 取整，小于 1 取两位）。</summary>
        public static string Pct(double pct)
        {
            double abs = Math.Abs(pct);
            string num = abs >= 1.0
                ? Math.Round(abs).ToString("0")
                : abs.ToString("0.00");
            return (pct >= 0 ? "高 " : "低 ") + num + "%";
        }

        public static string DevPct(double dev)
        {
            return Pct(PctFromDev(dev));
        }

        /// <summary>
        /// 均线口径的名字。用「60 日 / 200 日」而不是「3 月 / 1 年」：
        /// 交易日 60 天≈3 个月、200 天≈1 年，但指数每年交易日数会变，
        /// 写日数才是数据里真正用的那个值。
        /// </summary>
        public static string MaLabel(string binding)
        {
            return binding == "dev60" ? "60日均价" : "200日均价";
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
