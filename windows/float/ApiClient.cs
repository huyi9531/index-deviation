using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Threading.Tasks;

namespace IndexFloat
{
    /// <summary>
    /// 只读 `/api/all`。不做任何判定 —— 是否触发读 `actionable` / `flags[].triggered`，
    /// 该看哪条均线读 `binding`。客户端自己比阈值就会造出第二套判定，站点为此返工过。
    /// </summary>
    class ApiClient
    {
        public const string DefaultBase = "https://index.aiconductor.top";

        readonly string baseUrl;

        public ApiClient(string baseUrl)
        {
            this.baseUrl = baseUrl.TrimEnd('/');
        }

        public string BaseUrl { get { return baseUrl; } }

        /// <summary>
        /// 拉一次原始 JSON，硬超时 30 秒。
        ///
        /// 为什么不是 15 秒：站点跑在免费版 Workers 上，实例回收后第一个请求要冷启动，
        /// 实测最长挂到 **85 秒**。15 秒会在冷启动时直接误判成「连不上」——
        /// 用户看到的就是打开就永远「暂时连不上」。
        /// 30 秒能覆盖大部分冷启动，也不至于让人干等太久。
        ///
        /// `WebClient` 的 `WebRequest.Timeout` **只对同步方法生效** —— 对
        /// `DownloadStringTaskAsync` 完全没用：实测线上响应慢时，配置了 15 秒超时，
        /// 实际挂了 85 秒才返回，`Loading` 态就那么一直转着。
        /// 所以要用 Task.WhenAny 手工兜底，超时就 CancelAsync 掉。
        /// </summary>
        public async Task<string> FetchRawAsync()
        {
            const int timeoutMs = 30000;
            TimeoutWebClient wc = new TimeoutWebClient(timeoutMs);
            try
            {
                wc.Encoding = System.Text.Encoding.UTF8;
                wc.Headers[HttpRequestHeader.Accept] = "application/json";
                Task<string> task = wc.DownloadStringTaskAsync(baseUrl + "/api/all");
                Task done = await Task.WhenAny(task, Task.Delay(timeoutMs));
                if (done != task)
                {
                    try { wc.CancelAsync(); } catch (Exception) { }
                    throw new TimeoutException("请求超过 " + (timeoutMs / 1000) + " 秒未返回");
                }
                return await task;
            }
            finally
            {
                try { wc.Dispose(); } catch (Exception) { }
            }
        }

        /// <summary>
        /// 解析整批数据。字段名与 `service.ts` 的 `alertState` 返回值一一对应；
        /// 缺字段一律回落默认值，但不允许缺 `indices`（那说明拿到的不是这个接口）。
        /// </summary>
        public FloatSnapshot Parse(string json)
        {
            Dictionary<string, object> root = Json.AsObj(Json.Parse(json));
            if (root == null) throw new FormatException("响应不是 JSON 对象");

            List<object> arr = Json.GetArr(root, "indices");
            if (arr == null) throw new FormatException("响应缺 indices 数组");

            FloatSnapshot snap = new FloatSnapshot();
            snap.Rows = new List<IndexRow>(arr.Count);
            snap.WorstSource = "live";
            snap.FetchedAtUtc = DateTime.MaxValue;

            foreach (object item in arr)
            {
                Dictionary<string, object> o = Json.AsObj(item);
                if (o == null) continue;

                IndexRow r = new IndexRow();
                r.Id = Json.GetStr(o, "indexId", "");
                if (r.Id.Length == 0) continue;
                r.Name = Json.GetStr(o, "name", r.Id);
                r.Market = Json.GetStr(o, "market", "");
                r.Dev60 = Json.GetNum(o, "dev60", 0);
                r.Dev200 = Json.GetNum(o, "dev200", 0);
                r.Binding = Json.GetStr(o, "binding", null);
                r.BindingDev = Json.GetNumOrNull(o, "bindingDev");
                r.Actionable = Json.GetBool(o, "actionable", false);
                r.TriggeredSide = Json.GetStr(o, "triggeredSide", null);
                r.Date = Json.GetScalarText(o, "date", "");

                Dictionary<string, object> meta = Json.GetObj(o, "meta");
                r.Source = Json.GetStr(meta, "source", "live");
                r.FetchedAtUtc = ParseUtc(Json.GetStr(meta, "fetchedAt", ""));

                if (r.Actionable) snap.ActionableCount++;
                if (SourceRank(r.Source) > SourceRank(snap.WorstSource)) snap.WorstSource = r.Source;
                if (r.FetchedAtUtc < snap.FetchedAtUtc) snap.FetchedAtUtc = r.FetchedAtUtc;

                snap.Rows.Add(r);
            }

            if (snap.Rows.Count == 0) throw new FormatException("indices 为空");
            if (snap.FetchedAtUtc == DateTime.MaxValue) snap.FetchedAtUtc = DateTime.UtcNow;

            // 按 |binding 偏离度| 降序：涨跌不分开，谁偏得厉害谁在上。
            // List.Sort 不稳定，用 OrderBy 保证同幅度时顺序不随刷新跳动。
            snap.Rows.Sort(delegate(IndexRow a, IndexRow b)
            {
                int c = b.Magnitude.CompareTo(a.Magnitude);
                return c != 0 ? c : string.CompareOrdinal(a.Id, b.Id);
            });

            return snap;
        }

        static int SourceRank(string s)
        {
            if (s == "snapshot") return 2;
            if (s == "cached") return 1;
            return 0;
        }

        static DateTime ParseUtc(string iso)
        {
            if (string.IsNullOrEmpty(iso)) return DateTime.UtcNow;
            try
            {
                return DateTime.Parse(
                    iso,
                    CultureInfo.InvariantCulture,
                    DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal);
            }
            catch (Exception)
            {
                return DateTime.UtcNow;
            }
        }
    }

    /// <summary>
    /// WebClient 没有超时属性 —— 网络挂起时请求会一直挂着，轮询永久卡死且毫无日志。
    /// 站点侧踩过一模一样的坑（通知 worker 的 `AbortSignal.timeout`），这里覆写 GetWebRequest 补上。
    /// </summary>
    class TimeoutWebClient : WebClient
    {
        readonly int timeoutMs;

        public TimeoutWebClient(int timeoutMs)
        {
            this.timeoutMs = timeoutMs;
        }

        protected override WebRequest GetWebRequest(Uri address)
        {
            WebRequest r = base.GetWebRequest(address);
            if (r != null) r.Timeout = timeoutMs;
            return r;
        }
    }
}
