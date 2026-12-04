using System;
using System.Collections.Generic;
using System.IO;

namespace IndexFloat
{
    /// <summary>
    /// 纯逻辑自检。`IndexFloat.exe --selftest` 跑，不发网络、不弹窗、不改注册表。
    ///
    /// 为什么要有它：界面可以靠截图看，解析器不行 —— 一个 `\u` 转义漏了，表现是
    /// 某天某个名字变成乱码，肉眼很难归因。这里把边界钉死，改完解析器先跑它。
    /// 结果写 %TEMP%\indexfloat-selftest.log，退出码 0 = 全过。
    /// </summary>
    static class SelfTest
    {
        static int failed;
        static int total;
        static List<string> lines = new List<string>();

        public static int Run()
        {
            failed = 0;
            total = 0;
            lines.Clear();

            TestBasics();
            TestUnicode();
            TestNumbers();
            TestFormatting();
            TestMalformed();
            TestRealPayloadShape();
            TestEventTracker();
            TestAges();
            TestPersistence();
            TestMotion();

            lines.Add("checks=" + total);
            lines.Add(failed == 0 ? "PASS" : "FAIL (" + failed + " 项)");
            Write();
            return failed == 0 ? 0 : 1;
        }

        static void TestBasics()
        {
            const string S = "{\"a\":1,\"b\":\"x\",\"c\":true,\"d\":null,\"e\":[1,2],\"f\":{\"g\":2.5}}";
            Dictionary<string, object> o = Json.AsObj(Json.Parse(S));
            Check("basics.num", Json.GetNum(o, "a", 0) == 1);
            Check("basics.str", Json.GetStr(o, "b", "") == "x");
            Check("basics.bool", Json.GetBool(o, "c", false));
            Check("basics.null", Json.Get(o, "d") == null);
            List<object> arr = Json.GetArr(o, "e");
            Check("basics.arr", arr != null && arr.Count == 2);
            Check("basics.nested", Json.GetNum(Json.GetObj(o, "f"), "g", 0) == 2.5);
            Check("basics.missing", Json.GetNum(o, "zzz", -1) == -1);
        }

        static void TestUnicode()
        {
            Dictionary<string, object> o = Json.AsObj(Json.Parse("{\"n\":\"\\u6caa\\u6df1300\"}"));
            Check("unicode.escape", Json.GetStr(o, "n", "") == "沪深300");

            Dictionary<string, object> o2 = Json.AsObj(Json.Parse("{\"n\":\"沪深300\"}"));
            Check("unicode.literal", Json.GetStr(o2, "n", "") == "沪深300");
        }

        static void TestNumbers()
        {
            Dictionary<string, object> o = Json.AsObj(Json.Parse("{\"a\":-11.5,\"b\":1e3,\"c\":-0.001,\"d\":0}"));
            Check("num.negative", Math.Abs(Json.GetNum(o, "a", 0) + 11.5) < 1e-9);
            Check("num.exponent", Json.GetNum(o, "b", 0) == 1000);
            Check("num.small", Math.Abs(Json.GetNum(o, "c", 1) + 0.001) < 1e-12);
            Check("num.zero", Json.GetNum(o, "d", -1) == 0);

            double? maybe = Json.GetNumOrNull(o, "a");
            Check("num.nullable", maybe.HasValue && Math.Abs(maybe.Value + 11.5) < 1e-9);
            Check("num.nullable-missing", !Json.GetNumOrNull(o, "nope").HasValue);
        }

        /// <summary>
        /// 显示口径。亮态那句话必须带方向词 —— 裸数字会被读成「涨跌幅」。
        /// </summary>
        static void TestFormatting()
        {
            Check("fmt.dev-negative", Fmt.Dev(-35.89) == "-35.89%");
            Check("fmt.dev-positive", Fmt.Dev(4.9) == "+4.90%");
            Check("fmt.dev-zero", Fmt.Dev(0) == "0.00%");
            Check("fmt.event-down", Fmt.EventValue(-35.89) == "低 35.89%");
            Check("fmt.event-up", Fmt.EventValue(12.3) == "高 12.30%");
            Check("fmt.event-small", Fmt.EventValue(-0.05) == "低 0.05%");
            Check("fmt.label-60", Fmt.DevLabel("dev60") == "60日偏离");
            Check("fmt.label-200", Fmt.DevLabel("dev200") == "200日偏离");
        }

        static void TestMalformed()
        {
            CheckThrows("bad.trailing", "{}x");
            CheckThrows("bad.unclosed-obj", "{\"a\":1");
            CheckThrows("bad.unclosed-arr", "[1,2");
            CheckThrows("bad.bare-key", "{a:1}");
            CheckThrows("bad.bad-escape", "{\"a\":\"\\q\"}");
        }

        /// <summary>
        /// 用真实 /api/all 的一小段形状做断言 —— 字段名一旦改名，这里先红。
        /// 只留结构与类型，不锁具体数值（数值每天都在变）。
        /// </summary>
        static void TestRealPayloadShape()
        {
            const string S = "{\"ok\":true,\"count\":1,\"indices\":[{" +
                "\"indexId\":\"nasdaq\",\"name\":\"纳斯达克100\",\"date\":20261202,\"dev60\":4.48,\"dev200\":-2.16," +
                "\"binding\":\"dev60\",\"bindingDev\":4.48,\"actionable\":true,\"triggeredSide\":\"up\"," +
                "\"meta\":{\"source\":\"live\",\"fetchedAt\":\"2026-12-02T06:32:00.000Z\"}," +
                "\"flags\":[{\"key\":\"up60\",\"value\":4.48,\"threshold\":4,\"triggered\":true}]}]}";

            Dictionary<string, object> root = Json.AsObj(Json.Parse(S));
            Check("payload.ok", Json.GetBool(root, "ok", false));
            Check("payload.count", Json.GetNum(root, "count", 0) == 1);

            List<object> rows = Json.GetArr(root, "indices");
            Check("payload.rows", rows != null && rows.Count == 1);

            Dictionary<string, object> r = Json.AsObj(rows[0]);
            Check("payload.id", Json.GetStr(r, "indexId", "") == "nasdaq");
            Check("payload.name", Json.GetStr(r, "name", "") == "纳斯达克100");
            // date 是数字不是字符串 —— 读成空串会让老化永远停在 1 天
            Check("payload.date", Json.GetScalarText(r, "date", "") == "20261202");
            Check("payload.binding", Json.GetStr(r, "binding", "") == "dev60");
            Check("payload.side", Json.GetStr(r, "triggeredSide", "") == "up");
            Check("payload.source", Json.GetStr(Json.GetObj(r, "meta"), "source", "") == "live");

            List<object> flags = Json.GetArr(r, "flags");
            Check("payload.flags", flags != null && flags.Count == 1);
            Dictionary<string, object> f = Json.AsObj(flags[0]);
            Check("payload.flag-triggered", Json.GetBool(f, "triggered", false));
            Check("payload.flag-threshold", Json.GetNum(f, "threshold", 0) == 4);
        }

        // ── 事件 / 老化 / 状态文件（v2 暗驾驶舱） ────────────────────

        static IndexRow Row(string id, bool actionable, string side, double dev, string date)
        {
            IndexRow r = new IndexRow();
            r.Id = id;
            r.Name = id;
            r.Actionable = actionable;
            r.TriggeredSide = side;
            r.BindingDev = dev;
            r.Dev60 = dev;
            r.Dev200 = dev;
            r.Date = date;
            return r;
        }

        /// <summary>
        /// 事件 = 触发集合的对称差。这几条锁住的是「状态」与「事件」的分界：
        /// 同集合反复轮询不得产生事件，否则每次刷新都会亮一次。
        /// </summary>
        static void TestEventTracker()
        {
            const string D1 = "20260101";
            const string D2 = "20260102";

            // 首次运行：把当前集合当作已确认，不产生事件
            EventTracker t = new EventTracker();
            List<FloatEvent> ev = t.Update(new IndexRow[] { Row("a", true, "down", -11, D1) });
            Check("event.first-run", ev.Count == 0);
            Check("event.first-run-acked", t.Acked != null && t.Acked.Contains("a"));

            // 新增
            ev = t.Update(new IndexRow[] {
                Row("a", true, "down", -11, D2),
                Row("b", true, "down", -9, D2),
            });
            Check("event.added", ev.Count == 1 && ev[0].Kind == "add" && ev[0].Id == "b");

            // 未确认时反复轮询：事件不增多也不消失（它不是「一次性脉冲」）
            ev = t.Update(new IndexRow[] {
                Row("a", true, "down", -11, D2),
                Row("b", true, "down", -9, D2),
            });
            Check("event.stable", ev.Count == 1 && ev[0].Id == "b");

            // 解除
            EventTracker t2 = new EventTracker();
            t2.Update(new IndexRow[] {
                Row("a", true, "down", -11, D1),
                Row("b", true, "down", -9, D1),
            });
            ev = t2.Update(new IndexRow[] { Row("a", true, "down", -11, D2) });
            Check("event.cleared", ev.Count == 1 && ev[0].Kind == "clear" && ev[0].Id == "b");

            // 新增后又在确认前解除：净变化为零，不该亮
            EventTracker tc = new EventTracker();
            tc.Update(new IndexRow[] { Row("q", true, "down", -2, D1) });
            tc.Update(new IndexRow[] { Row("q", true, "down", -2, D1), Row("a", true, "down", -9, D1) });
            ev = tc.Update(new IndexRow[] { Row("q", true, "down", -2, D1) });
            Check("event.cancel", ev.Count == 0);

            // 数据源恢复后的第一批：只重设基线，不把「快照→实时」当成一串真实变化
            EventTracker tr = new EventTracker();
            tr.Update(new IndexRow[] { Row("a", true, "down", -11, D1), Row("b", true, "down", -9, D1) });
            tr.Rebase(new IndexRow[] { Row("a", false, null, -11, D1) });
            ev = tr.Update(new IndexRow[] { Row("a", false, null, -11, D1) });
            Check("event.rebase", ev.Count == 0);

            // 混合：两条新增 + 一条解除，add 在前、按 |dev| 降序
            EventTracker t3 = new EventTracker();
            t3.Update(new IndexRow[] { Row("x", true, "down", -3, D1) });
            ev = t3.Update(new IndexRow[] {
                Row("a", true, "down", -5, D2),
                Row("b", true, "down", -9, D2),
            });
            int adds = 0, clears = 0;
            foreach (FloatEvent e in ev)
            {
                if (e.Kind == "add") adds++;
                if (e.Kind == "clear") clears++;
            }
            Check("event.multi", ev.Count == 3 && adds == 2 && clears == 1);
            Check("event.order", ev.Count == 3 && ev[0].Id == "b" && ev[1].Id == "a" && ev[2].Kind == "clear");

            // 确认后同一批数据不再产生事件
            t3.Acknowledge(new IndexRow[] {
                Row("a", true, "down", -5, D2),
                Row("b", true, "down", -9, D2),
            });
            ev = t3.Update(new IndexRow[] {
                Row("a", true, "down", -5, D2),
                Row("b", true, "down", -9, D2),
            });
            Check("ack.clears", ev.Count == 0);
        }

        /// <summary>
        /// 老化按「数据末日」计交易日：同一根 K 线重复轮询不能加天，
        /// 否则一天开 6 次轮询就会把 10 天熬成 2 天。
        /// </summary>
        static void TestAges()
        {
            const string D1 = "20260101";
            const string D2 = "20260102";

            EventTracker t = new EventTracker();
            t.Update(new IndexRow[] { Row("a", true, "down", -11, D1) });
            Check("age.first", t.DaysOf("a") == 1);

            t.Update(new IndexRow[] { Row("a", true, "down", -11, D2) });
            Check("age.inc", t.DaysOf("a") == 2);

            t.Update(new IndexRow[] { Row("a", true, "down", -11, D2) });
            Check("age.same-day", t.DaysOf("a") == 2);

            t.Update(new IndexRow[] { Row("a", false, null, -11, D2) });
            Check("age.reset", t.DaysOf("a") == 0);
        }

        static void TestPersistence()
        {
            EventTracker t = new EventTracker();
            t.Acked = new HashSet<string>();
            t.Acked.Add("a");
            Age age = new Age();
            age.Since = "20260101";
            age.Days = 3;
            age.Last = "20260105";
            t.Ages["a"] = age;

            EventTracker back = new EventTracker();
            back.LoadFragment(Json.AsObj(Json.Parse("{" + t.ToFragment() + "}")));
            Check("tracker.roundtrip",
                back.Acked != null && back.Acked.Contains("a") && back.DaysOf("a") == 3);
        }

        // ── 过渡动效（弹簧 / 进度 / 命中） ──────────────────

        /// <summary>
        /// 这几条锁的是「动效的形状」而不是观感：
        /// 收敛、过冲带、临界阻尼不过冲、进度的起止与取轴、命中的圆角与直角。
        /// 改弹簧参数或改命中判定先跑它 —— 观感靠截图，几何靠这里。
        /// </summary>
        static void TestMotion()
        {
            Geom dark = new Geom(40, 40, 6);
            Geom lit = new Geom(252, 40, 10);
            Geom exp = new Geom(252, 323, 10);
            SpringSpec lively = Motion.Lively();
            SpringSpec steady = new SpringSpec(1.0f, 0.30f);

            List<Geom> f = Motion.Record(dark, lit, lively, 120);
            Check("motion.frames", f.Count >= 2);
            Check("motion.converges", Math.Abs(f[f.Count - 1].W - lit.W) < 0.5f);

            float over = Motion.Overshoot(dark, lit, f);
            // 灵动档的过冲要看得见（>0.5%）但不能喧哗（<4%）—— 两个边界都要钉住，
            // 只钉上限的话，把阻尼写成 1.0 也会“通过”，而那已经不叫灵动了。
            Check("motion.overshoot-band", over > 0.005f && over < 0.04f);
            float settle = Motion.SettleSeconds(lit, f);
            Check("motion.settle", settle > 0.20f && settle < 0.45f);

            List<Geom> fs = Motion.Record(dark, lit, steady, 120);
            Check("motion.critical-no-overshoot", Motion.Overshoot(dark, lit, fs) < 0.002f);

            Check("motion.progress-start", Math.Abs(Motion.Progress(dark, lit, dark)) < 1e-4f);
            Check("motion.progress-end", Math.Abs(Motion.Progress(dark, lit, lit) - 1f) < 1e-4f);
            Geom mid = new Geom(146, 40, 8);
            Check("motion.progress-mid", Math.Abs(Motion.Progress(dark, lit, mid) - 0.5f) < 0.02f);
            // 只长高的那条腿（亮 → 展开）必须用高度取进度，否则宽度不变会让进度恒为 1
            Geom half = new Geom(252, 180, 10);
            float ph = Motion.Progress(lit, exp, half);
            Check("motion.progress-axis-h", ph > 0.45f && ph < 0.55f);

            Check("motion.hit-center", Motion.Hit(126, 20, 252, 40, 10));
            Check("motion.hit-edge", Motion.Hit(126, 0.5f, 252, 40, 10));
            Check("motion.hit-corner-out", !Motion.Hit(0.5f, 0.5f, 252, 40, 10));
            // 右下角是直角（贴屏幕角不留缺口）—— 这一点如果被“顺手改成四角圆”，
            // 屏幕上只是角落多了个 6px 的缺口，很难一眼看出来，但点这里就点空了。
            Check("motion.hit-square-corner", Motion.Hit(251.5f, 39.5f, 252, 40, 10));
            Check("motion.hit-outside", !Motion.Hit(-1, 10, 252, 40, 10));
        }

        // ── 断言辅助 ──────────────────────────────────────────────────────

        static void Check(string name, bool ok)
        {
            total++;
            if (ok) return;
            failed++;
            lines.Add("FAIL  " + name);
        }

        static void CheckThrows(string name, string json)
        {
            try
            {
                Json.Parse(json);
                Check(name + "（应抛异常却没抛）", false);
            }
            catch (FormatException)
            {
                // 期望路径
            }
            catch (Exception ex)
            {
                Check(name + "（抛错类型不对：" + ex.GetType().Name + "）", false);
            }
        }

        static void Write()
        {
            try
            {
                File.WriteAllText(
                    Path.Combine(Path.GetTempPath(), "indexfloat-selftest.log"),
                    string.Join(Environment.NewLine, lines.ToArray()) + Environment.NewLine);
            }
            catch (Exception) { }
        }
    }
}
