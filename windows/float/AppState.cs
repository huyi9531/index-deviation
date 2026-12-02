using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace IndexFloat
{
    /// <summary>
    /// 轮询与状态机。只管「什么时候拉、拉到了什么、要不要退避」，
    /// 不碰绘制 —— 窗口订阅 <see cref="Changed"/> 后自己重画。
    /// </summary>
    class AppState
    {
        /// <summary>数据超过这个时长就当「过期」，与 notify worker 的 trusted() 同口径。</summary>
        const double StaleHours = 3;

        readonly ApiClient client;
        readonly Timer timer;
        readonly HashSet<string> lastTriggered = new HashSet<string>();

        FloatSnapshot last;
        int failStreak;
        bool polling;
        int addedCount;
        DateTime addedUntilUtc = DateTime.MinValue;

        /// <summary>数据或状态变了。在 UI 线程上触发。</summary>
        public event EventHandler Changed;

        public AppState(string baseUrl)
        {
            client = new ApiClient(baseUrl);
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
        /// 数据可信度。snapshot 单独一档（内置快照，不是这次拉的），
        /// cached 或超 3 小时算「过期」。
        /// </summary>
        public string SourceBadge
        {
            get
            {
                if (IsLoading) return null;
                if (last.WorstSource == "snapshot") return "快照";
                if (last.WorstSource == "cached") return "过期";
                if (HoursOld() >= StaleHours) return "过期";
                return null;
            }
        }

        /// <summary>一小时内才显示的新增数，过后回到普通计数。</summary>
        public int AddedCount
        {
            get { return DateTime.UtcNow < addedUntilUtc ? addedCount : 0; }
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

                // 触发集合的差集 = 新增。只在「上一次有数据」时比较，
                // 否则首次启动会把全部触发当成新增。
                HashSet<string> now = new HashSet<string>();
                foreach (IndexRow r in snap.Rows)
                    if (r.Actionable) now.Add(r.Id);

                if (last != null && last.Rows != null)
                {
                    int add = 0;
                    foreach (string id in now)
                        if (!lastTriggered.Contains(id)) add++;
                    if (add > 0)
                    {
                        addedCount = add;
                        addedUntilUtc = DateTime.UtcNow.AddHours(1);
                    }
                }

                lastTriggered.Clear();
                foreach (string id in now) lastTriggered.Add(id);

                last = snap;
                failStreak = 0;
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
                seconds = InTradingHours() ? 600 : 3600;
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
    }
}
