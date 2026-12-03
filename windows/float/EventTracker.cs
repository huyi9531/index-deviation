using System;
using System.Collections.Generic;
using System.Text;

namespace IndexFloat
{
    /// <summary>一条「未确认事件」：某个指数的触发状态刚变了。</summary>
    class FloatEvent
    {
        public string Id;
        public string Name;
        /// <summary>"add" = 刚进入触发，"clear" = 刚离开触发。</summary>
        public string Kind;
        /// <summary>"down" / "up"；clear 事件为 null。</summary>
        public string Side;
        /// <summary>事件发生时的 binding 偏离度（clear 事件不用）。</summary>
        public double Dev;

        public string Text()
        {
            if (Kind == "clear") return Name + " 回到均价";
            return Name + " " + Fmt.DevPct(Dev);
        }
    }

    /// <summary>本机观察到的连续触发时长。按服务端给的数据末日计交易日。</summary>
    class Age
    {
        /// <summary>本机第一次看到它触发的那根 K 线日期（YYYYMMDD）。</summary>
        public string Since;
        /// <summary>观察到的交易日数，从 1 开始。</summary>
        public int Days;
        /// <summary>上次计入的那根 K 线日期 —— 同一个日期重复轮询不再加天。</summary>
        public string Last;
    }

    /// <summary>
    /// 事件与老化的纯逻辑。没有 Timer、没有 WinForms、不碰网络与磁盘 —— 所以能被 --selftest 直接验。
    ///
    /// 为什么事件要单独算：`actionable` 是**状态**，不是**事件**。实测任意一天有 44% 的概率
    /// 至少一个指数处于触发（一段平均持续 6~14 个交易日），所以「现在有几个亮着」几乎恒定，
    /// 而「刚刚变了」才是稀有且值得打扰的那件事。这里只做差集，不做阈值判定。
    /// </summary>
    class EventTracker
    {
        /// <summary>连续触发到这么多交易日就算「长期」——不再计入头部的涨跌计数。</summary>
        public const int LongRunDays = 10;

        /// <summary>上次确认时的触发集合。null = 尚未初始化（首次运行）。</summary>
        public HashSet<string> Acked;

        public Dictionary<string, Age> Ages = new Dictionary<string, Age>();

        /// <summary>
        /// 吃进一批数据：推进老化，返回**尚未确认**的事件（不消费它们）。
        /// 首次调用会把当前集合当成已确认 —— 否则第一次启动会把全部历史触发当成「新增」。
        /// </summary>
        public List<FloatEvent> Update(IList<IndexRow> rows)
        {
            Dictionary<string, IndexRow> byId = new Dictionary<string, IndexRow>();
            HashSet<string> current = new HashSet<string>();

            if (rows != null)
            {
                foreach (IndexRow r in rows)
                {
                    if (r == null || string.IsNullOrEmpty(r.Id)) continue;
                    byId[r.Id] = r;

                    if (!r.Actionable)
                    {
                        Ages.Remove(r.Id);
                        continue;
                    }

                    current.Add(r.Id);

                    string date = r.Date == null ? "" : r.Date;
                    Age a;
                    if (!Ages.TryGetValue(r.Id, out a))
                    {
                        // 第一次观察到它触发：本机从今天开始记账
                        a = new Age();
                        a.Since = date;
                        a.Days = 1;
                        a.Last = date;
                        Ages[r.Id] = a;
                        continue;
                    }
                    // 只有数据末日前进才算又过了一个交易日。
                    // 用「轮询次数」计天会让一天开 6 次就熬成 10 天。
                    if (date.Length > 0 && date != a.Last)
                    {
                        a.Days++;
                        a.Last = date;
                    }
                }
            }

            DropAgesNotIn(byId);

            // 首次运行：把当前集合当作已确认，不产生事件
            if (Acked == null)
            {
                Acked = new HashSet<string>(current);
                return new List<FloatEvent>();
            }

            List<FloatEvent> adds = new List<FloatEvent>();
            foreach (string id in current)
            {
                if (Acked.Contains(id)) continue;
                IndexRow r = byId[id];
                FloatEvent e = new FloatEvent();
                e.Id = id;
                e.Name = r.Name;
                e.Kind = "add";
                e.Side = r.TriggeredSide;
                e.Dev = r.BindingDev.HasValue ? r.BindingDev.Value : r.Dev200;
                adds.Add(e);
            }
            adds.Sort(delegate(FloatEvent x, FloatEvent y)
            {
                int c = Math.Abs(y.Dev).CompareTo(Math.Abs(x.Dev));
                return c != 0 ? c : string.CompareOrdinal(x.Id, y.Id);
            });

            List<FloatEvent> clears = new List<FloatEvent>();
            foreach (string id in Acked)
            {
                if (current.Contains(id)) continue;
                FloatEvent e = new FloatEvent();
                e.Id = id;
                e.Kind = "clear";
                e.Side = null;
                e.Dev = 0;
                IndexRow r;
                e.Name = byId.TryGetValue(id, out r) ? r.Name : id;
                clears.Add(e);
            }
            clears.Sort(delegate(FloatEvent x, FloatEvent y)
            {
                return string.CompareOrdinal(x.Id, y.Id);
            });

            List<FloatEvent> all = new List<FloatEvent>(adds.Count + clears.Count);
            all.AddRange(adds);
            all.AddRange(clears);
            return all;
        }

        /// <summary>确认：把当前触发集合记为已确认。不可信的数据由调用方拦住，这里不管。</summary>
        public void Acknowledge(IList<IndexRow> rows)
        {
            HashSet<string> current = new HashSet<string>();
            if (rows != null)
            {
                foreach (IndexRow r in rows)
                {
                    if (r == null || string.IsNullOrEmpty(r.Id)) continue;
                    if (r.Actionable) current.Add(r.Id);
                }
            }
            Acked = current;
        }

        /// <summary>误确认的退路：清空已确认集合，让当前触发全部重新变成未确认事件。</summary>
        public void Relight()
        {
            Acked = new HashSet<string>();
        }

        public int DaysOf(string id)
        {
            Age a;
            return Ages.TryGetValue(id, out a) ? a.Days : 0;
        }

        public bool IsLong(string id)
        {
            return DaysOf(id) >= LongRunDays;
        }

        void DropAgesNotIn(Dictionary<string, IndexRow> byId)
        {
            List<string> drop = null;
            foreach (string id in Ages.Keys)
            {
                if (byId.ContainsKey(id)) continue;
                if (drop == null) drop = new List<string>();
                drop.Add(id);
            }
            if (drop == null) return;
            foreach (string id in drop) Ages.Remove(id);
        }

        /// <summary>
        /// 序列化成 state.json 里的两段（不带外层花括号）。
        /// Acked 为 null（还没拉到第一批数据）时**不写 acked 键** —— 写成空数组会被下次启动
        /// 读成「已确认 0 个」，于是现有触发全部变成「新增」，一开就亮一串。
        /// </summary>
        public string ToFragment()
        {
            StringBuilder sb = new StringBuilder();
            if (Acked != null)
            {
                sb.Append("\"acked\":[");
                bool first = true;
                foreach (string id in Acked)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append('"').Append(Esc(id)).Append('"');
                }
                sb.Append("],");
            }
            sb.Append("\"ages\":{");
            bool firstAge = true;
            foreach (KeyValuePair<string, Age> kv in Ages)
            {
                if (!firstAge) sb.Append(',');
                firstAge = false;
                sb.Append('"').Append(Esc(kv.Key)).Append("\":{\"since\":\"")
                  .Append(Esc(kv.Value.Since)).Append("\",\"days\":")
                  .Append(kv.Value.Days).Append(",\"last\":\"")
                  .Append(Esc(kv.Value.Last)).Append("\"}");
            }
            sb.Append('}');
            return sb.ToString();
        }

        /// <summary>从 state.json 的根对象里读回。缺 acked 键 = 保持未初始化（首次运行）。</summary>
        public void LoadFragment(Dictionary<string, object> root)
        {
            if (root == null) return;

            List<object> arr = Json.GetArr(root, "acked");
            if (arr != null)
            {
                Acked = new HashSet<string>();
                foreach (object o in arr)
                {
                    string s = o as string;
                    if (s != null) Acked.Add(s);
                }
            }

            Dictionary<string, object> agesObj = Json.GetObj(root, "ages");
            if (agesObj == null) return;
            foreach (KeyValuePair<string, object> kv in agesObj)
            {
                Dictionary<string, object> one = Json.AsObj(kv.Value);
                if (one == null) continue;
                Age a = new Age();
                a.Since = Json.GetStr(one, "since", "");
                a.Days = (int)Json.GetNum(one, "days", 0);
                a.Last = Json.GetStr(one, "last", "");
                Ages[kv.Key] = a;
            }
        }

        static string Esc(string s)
        {
            if (s == null) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
        }
    }

    /// <summary>state.json 的解析辅助。纯函数，方便自检。</summary>
    static class Store
    {
        /// <summary>
        /// 解析窗口锚点。新格式直接读 right/bottom；旧格式只有 x/y 时按当时的窗口尺寸
        /// 反推右下角（v1 存的是左上角）。都没有就返回 false，交给调用方回右下角。
        /// </summary>
        public static bool TryAnchor(
            Dictionary<string, object> root,
            int legacyWidth,
            int legacyHeight,
            out int right,
            out int bottom)
        {
            right = 0;
            bottom = 0;
            if (root == null) return false;

            double r = Json.GetNum(root, "right", double.NaN);
            double b = Json.GetNum(root, "bottom", double.NaN);
            if (!double.IsNaN(r) && !double.IsNaN(b) && r > 0 && b > 0)
            {
                right = (int)r;
                bottom = (int)b;
                return true;
            }

            double x = Json.GetNum(root, "x", double.NaN);
            double y = Json.GetNum(root, "y", double.NaN);
            if (!double.IsNaN(x) && !double.IsNaN(y))
            {
                right = (int)x + legacyWidth;
                bottom = (int)y + legacyHeight;
                return true;
            }
            return false;
        }
    }
}
