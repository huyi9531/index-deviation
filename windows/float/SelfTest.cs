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
        static List<string> lines = new List<string>();

        public static int Run()
        {
            failed = 0;
            lines.Clear();

            TestBasics();
            TestUnicode();
            TestNumbers();
            TestMalformed();
            TestRealPayloadShape();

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
                "\"indexId\":\"nasdaq\",\"name\":\"纳斯达克100\",\"dev60\":4.48,\"dev200\":-2.16," +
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
            Check("payload.binding", Json.GetStr(r, "binding", "") == "dev60");
            Check("payload.side", Json.GetStr(r, "triggeredSide", "") == "up");
            Check("payload.source", Json.GetStr(Json.GetObj(r, "meta"), "source", "") == "live");

            List<object> flags = Json.GetArr(r, "flags");
            Check("payload.flags", flags != null && flags.Count == 1);
            Dictionary<string, object> f = Json.AsObj(flags[0]);
            Check("payload.flag-triggered", Json.GetBool(f, "triggered", false));
            Check("payload.flag-threshold", Json.GetNum(f, "threshold", 0) == 4);
        }

        // ── 断言辅助 ──────────────────────────────────────────────────────

        static void Check(string name, bool ok)
        {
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
