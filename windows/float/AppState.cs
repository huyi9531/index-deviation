using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace IndexFloat
{
    /// <summary>
    /// 轮询与状态机。只管「什么时候拉、拉到了什么、要不要退避」，
    /// 不碰绘制 —— 窗口订阅 <see cref="Changed"/> 后自己重画。
    ///
    /// v2 起它同时是 `state.json` 的**唯一写者**：窗口位置锚点、已确认的触发集合、
    /// 本机记录的老化天数、常亮模式，全在这里落盘。窗口不再自己读写文件。
    /// </summary>
    class AppState
    {
        /// <summary>数据超过这个时长就当「过期」，与 notify worker 的 trusted() 同口径。</summary>
        const double StaleHours = 3;

        /// <summary>连续失败到这个次数就以「断开」示人 —— 有数据但连不上，比「过期」更准确。</summary>
        const int DisconnectedAfter = 3;

        readonly ApiClient client;
        readonly Timer timer;
        readonly EventTracker tracker = new EventTracker();
        readonly int pollOverride;

        /// <summary>state.json 的原始根对象。位置锚点可能还是旧格式，交给 Store 解析。</summary>
        Dictionary<string, object> storeRoot;

        FloatSnapshot last;
        int failStreak;
        bool polling;
        bool alwaysOn;
        int anchorRight;
        int anchorBottom;
        /// <summary>上一批数据是不是不可信。恢复可信后的第一批只重设基线，不报事件。</summary>
        bool wasUntrusted;

        /// <summary>数据或状态变了。在 UI 线程上触发。</summary>
        public event EventHandler Changed;

        public AppState(string baseUrl)
            : this(baseUrl, 0)
        {
        }

        public AppState(string baseUrl, int pollSeconds)
        {
            client = new ApiClient(baseUrl);
            pollOverride = pollSeconds;
            LoadStore();

            timer = new Timer();
            timer.Tick += delegate(object s, EventArgs e)
            {
                timer.Stop();
                PollAsync();
            };
        }

        public FloatSnapshot Last { get { return last; } }

        public string BaseUrl { get { return client.BaseUrl; } }

        /// <summary>连续失败次数，供窗口区分「刚断网」与「一直没好」。</summary>
        public int FailStreak { get { return failStreak; } }

        /// <summary>尚未确认的事件。空 = 没有什么新事。</summary>
        public IList<FloatEvent> Pending { get { return tracker.Pending; } }

        public int DaysOf(string id) { return tracker.DaysOf(id); }

        public bool IsLong(string id) { return tracker.IsLong(id); }

        /// <summary>常亮模式：不看事件，永远显示胶囊。这是 v1 行为的退路，也是试用的止损开关。</summary>
        public bool AlwaysOn
        {
            get { return alwaysOn; }
            set
            {
                if (alwaysOn == value) return;
                alwaysOn = value;
                SaveStore();
                RaiseChanged();
            }
        }

        public void Start()
        {
            PollAsync();
        }

        /// <summary>立刻重拉一次（右键菜单的「立即刷新」）。</summary>
        public void RefreshNow()
        {
            timer.Stop();
            PollAsync();
        }

        /// <summary>
        /// 还没有任何一条数据。失败时 AppState 会建一个空的 FloatSnapshot 占位，
        /// 所以不能只看 `last == null` —— 否则首次启动断网会走进「有数据但 0 触发」
        /// 的分支，显示成「全在均价附近 / 过期」。
        /// </summary>
        public bool IsLoading
        {
            get { return last == null || last.Rows == null || last.Rows.Count == 0; }
        }

        /// <summary>
        /// 数据可信度标签。null = 可信。顺序有讲究：
        /// 快照是「这批数据根本不是这次拉的」，比「连不上」更该先说；
        /// 有数据但连续失败 3 次 → 「断开」；cached 与超时归为「过期」。
        /// </summary>
        public string Badge
        {
            get
            {
                if (IsLoading) return null;
                if (last.WorstSource == "snapshot") return "快照";
                if (failStreak >= DisconnectedAfter) return "断开";
                if (last.WorstSource == "cached") return "过期";
                if (HoursOld() >= StaleHours) return "过期";
                return null;
            }
        }

        /// <summary>数据不可信。不可信时不产生事件、也不接受确认 —— 宁可不报，不报错的。</summary>
        public bool IsUntrusted { get { return Badge != null; } }

        public bool IsDisconnected { get { return failStreak >= DisconnectedAfter; } }

        // ── 位置锚点（右下角） ─────────────────────────────────────────────

        /// <summary>
        /// 解析窗口锚点。新格式读 right/bottom；旧格式 {x,y} 按传入的窗口尺寸反推右下角。
        /// 传尺寸而不是让这里知道 DPI —— DPI 只有窗口知道。
        /// </summary>
        public bool TryAnchor(int width, int height, out int right, out int bottom)
        {
            if (anchorRight > 0 && anchorBottom > 0)
            {
                right = anchorRight;
                bottom = anchorBottom;
                return true;
            }
            return Store.TryAnchor(storeRoot, width, height, out right, out bottom);
        }

        public void SetAnchor(int right, int bottom)
        {
            if (right <= 0 || bottom <= 0) return;
            if (anchorRight == right && anchorBottom == bottom) return;
            anchorRight = right;
            anchorBottom = bottom;
            SaveStore();
        }

        // ── 确认 ───────────────────────────────────────────────────────────

        /// <summary>
        /// 确认。不可信或还没数据时是空操作 —— 断网期间确认会把真实变化永久吞掉。
        /// 窗口仍然会收起，那由调用方决定。
        /// </summary>
        public void Acknowledge()
        {
            if (IsLoading || last == null || IsUntrusted) return;
            tracker.Acknowledge(last.Rows);
            SaveStore();
            RaiseChanged();
        }

        /// <summary>误确认的退路：让当前触发全部重新变成未确认事件。</summary>
        public void Relight()
        {
            if (last == null || IsLoading) return;
            tracker.Relight(last.Rows);
            SaveStore();
            RaiseChanged();
        }

        double HoursOld()
        {
            return (DateTime.UtcNow - last.FetchedAtUtc).TotalHours;
        }

        async void PollAsync()
        {
            if (polling) return;
            polling = true;
            try
            {
                FloatForm.Log("poll start");
                string json = await client.FetchRawAsync();
                FloatForm.Log("poll got " + json.Length + " bytes");
                FloatSnapshot snap = client.Parse(json);

                last = snap;
                failStreak = 0;

                // 数据不可信时不判定、沿用上次事件集（与 notify 的 trusted() 同口径）。
                // 否则「源挂了退到快照」会被当成一次真实的触发变化，报出假信号。
                if (IsUntrusted)
                {
                    wasUntrusted = true;
                }
                else
                {
                    bool firstRun = tracker.Acked == null;
                    if (wasUntrusted)
                    {
                        // 恢复后的第一批只重设基线：否则「快照里的旧集合 → 实时的新集合」
                        // 会被当成一串真实的触发/解除
                        wasUntrusted = false;
                        tracker.Rebase(snap.Rows);
                    }
                    else
                    {
                        tracker.Update(snap.Rows);
                    }
                    // 首次运行把当前集合记为已确认，要落盘一次，否则重启后又当成新增
                    if (firstRun) SaveStore();
                }
            }
            catch (Exception ex)
            {
                failStreak++;
                if (last == null)
                {
                    last = new FloatSnapshot();
                    last.Rows = new List<IndexRow>();
                    last.Error = ex.GetType().Name + ": " + ex.Message;
                }
                FloatForm.Log("poll failed (" + failStreak + "): " + ex.GetType().Name + " " + ex.Message);
            }
            finally
            {
                polling = false;
                ScheduleNext();
                RaiseChanged();
            }
        }

        void ScheduleNext()
        {
            // 失败退避从「秒」起步，而不是一上来就 20 分钟：
            // 站点是免费版 Workers，冷启动会让第一个请求超时，但下一次通常就快了。
            // 一上来退避 20 分钟等于「打开就是连不上，20 分钟内不会自己好」。
            int seconds;
            if (failStreak <= 0)
            {
                seconds = pollOverride > 0 ? pollOverride : (InTradingHours() ? 600 : 3600);
            }
            else if (failStreak == 1)
            {
                seconds = 60;
            }
            else if (failStreak == 2)
            {
                seconds = 120;
            }
            else if (failStreak == 3)
            {
                seconds = 300;
            }
            else
            {
                seconds = 1200;
            }

            timer.Interval = seconds * 1000;
            timer.Start();
            FloatForm.Log("next poll in " + seconds + "s (failStreak=" + failStreak + ")");
        }

        /// <summary>
        /// 交易时段只决定「拉多勤」，不决定「显示什么」 —— 数据三态由 meta.source 决定。
        /// 周末也照拉，只是拉得慢。
        /// </summary>
        static bool InTradingHours()
        {
            DateTime bj = Fmt.Beijing(DateTime.UtcNow);
            if (bj.DayOfWeek == DayOfWeek.Saturday || bj.DayOfWeek == DayOfWeek.Sunday) return false;
            return bj.Hour >= 9 && bj.Hour < 16;
        }

        void RaiseChanged()
        {
            EventHandler h = Changed;
            if (h != null) h(this, EventArgs.Empty);
        }

        // ── state.json ─────────────────────────────────────────────────────

        static string StorePath()
        {
            string dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "index-deviation-float");
            Directory.CreateDirectory(dir);
            return Path.Combine(dir, "state.json");
        }

        void LoadStore()
        {
            try
            {
                string p = StorePath();
                if (!File.Exists(p)) return;
                storeRoot = Json.AsObj(Json.Parse(File.ReadAllText(p)));
                if (storeRoot == null) return;
                alwaysOn = Json.GetBool(storeRoot, "alwaysOn", false);
                tracker.LoadFragment(storeRoot);
            }
            catch (Exception ex)
            {
                FloatForm.Log("load state failed: " + ex.Message);
            }
        }

        void SaveStore()
        {
            try
            {
                StringBuilder sb = new StringBuilder();
                sb.Append("{\"right\":").Append(anchorRight)
                  .Append(",\"bottom\":").Append(anchorBottom)
                  .Append(",\"alwaysOn\":").Append(alwaysOn ? "true" : "false")
                  .Append(',')
                  .Append(tracker.ToFragment())
                  .Append('}');
                File.WriteAllText(StorePath(), sb.ToString(), Encoding.UTF8);
            }
            catch (Exception ex)
            {
                FloatForm.Log("save state failed: " + ex.Message);
            }
        }
    }
}
