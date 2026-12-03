using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace IndexFloat
{
    /// <summary>
    /// 迷你 JSON 解析器。
    ///
    /// 为什么不用 `System.Web.Extensions` 的 JavaScriptSerializer：那会把 exe 从 7.5 KB
    /// 撑到 200 KB+，而我们只需要读一个固定结构的响应。为什么不用 DataContract 反序列化：
    /// 那要求先写一套带特性的模型类，字段一改就得同步改两处。
    ///
    /// 支持：object / array / string（含 \u 转义）/ number / true / false / null。
    /// 不支持：注释、尾逗号、NaN/Infinity —— 服务端不会产出这些，遇到即视为坏数据。
    /// 全部用 `ref int` 游标推进，不建中间字符串，31 KB 的响应解析在 1 ms 量级。
    /// </summary>
    static class Json
    {
        public static object Parse(string text)
        {
            if (text == null) throw new FormatException("JSON 为 null");
            int i = 0;
            object v = ParseValue(text, ref i);
            SkipWs(text, ref i);
            if (i != text.Length) throw new FormatException("JSON 尾部有多余内容 @" + i);
            return v;
        }

        static object ParseValue(string s, ref int i)
        {
            SkipWs(s, ref i);
            if (i >= s.Length) throw new FormatException("JSON 意外结束");
            char c = s[i];
            if (c == '{') return ParseObject(s, ref i);
            if (c == '[') return ParseArray(s, ref i);
            if (c == '"') return ParseString(s, ref i);
            if (c == 't') { Expect(s, ref i, "true"); return true; }
            if (c == 'f') { Expect(s, ref i, "false"); return false; }
            if (c == 'n') { Expect(s, ref i, "null"); return null; }
            return ParseNumber(s, ref i);
        }

        static Dictionary<string, object> ParseObject(string s, ref int i)
        {
            Dictionary<string, object> o = new Dictionary<string, object>();
            i++; // {
            SkipWs(s, ref i);
            if (i < s.Length && s[i] == '}') { i++; return o; }
            while (true)
            {
                SkipWs(s, ref i);
                if (i >= s.Length || s[i] != '"') throw new FormatException("JSON 键必须是字符串 @" + i);
                string key = ParseString(s, ref i);
                SkipWs(s, ref i);
                if (i >= s.Length || s[i] != ':') throw new FormatException("JSON 缺冒号 @" + i);
                i++;
                o[key] = ParseValue(s, ref i);
                SkipWs(s, ref i);
                if (i >= s.Length) throw new FormatException("JSON 对象未闭合");
                if (s[i] == ',') { i++; continue; }
                if (s[i] == '}') { i++; return o; }
                throw new FormatException("JSON 对象里出现意外字符 @" + i);
            }
        }

        static List<object> ParseArray(string s, ref int i)
        {
            List<object> a = new List<object>();
            i++; // [
            SkipWs(s, ref i);
            if (i < s.Length && s[i] == ']') { i++; return a; }
            while (true)
            {
                a.Add(ParseValue(s, ref i));
                SkipWs(s, ref i);
                if (i >= s.Length) throw new FormatException("JSON 数组未闭合");
                if (s[i] == ',') { i++; continue; }
                if (s[i] == ']') { i++; return a; }
                throw new FormatException("JSON 数组里出现意外字符 @" + i);
            }
        }

        static string ParseString(string s, ref int i)
        {
            i++; // "
            StringBuilder sb = new StringBuilder();
            while (true)
            {
                if (i >= s.Length) throw new FormatException("JSON 字符串未闭合");
                char c = s[i++];
                if (c == '"') return sb.ToString();
                if (c != '\\') { sb.Append(c); continue; }
                if (i >= s.Length) throw new FormatException("JSON 转义不完整");
                char e = s[i++];
                switch (e)
                {
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'u':
                        if (i + 4 > s.Length) throw new FormatException("JSON \\u 不完整");
                        sb.Append((char)int.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                        i += 4;
                        break;
                    default:
                        throw new FormatException("JSON 未知转义 \\" + e);
                }
            }
        }

        static double ParseNumber(string s, ref int i)
        {
            int start = i;
            if (i < s.Length && (s[i] == '-' || s[i] == '+')) i++;
            while (i < s.Length)
            {
                char c = s[i];
                if (char.IsDigit(c) || c == '.' || c == 'e' || c == 'E' || c == '+' || c == '-') i++;
                else break;
            }
            if (i == start) throw new FormatException("JSON 不是数字 @" + start);
            return double.Parse(s.Substring(start, i - start), CultureInfo.InvariantCulture);
        }

        static void Expect(string s, ref int i, string lit)
        {
            if (i + lit.Length > s.Length || string.CompareOrdinal(s, i, lit, 0, lit.Length) != 0)
                throw new FormatException("JSON 期望 " + lit + " @" + i);
            i += lit.Length;
        }

        static void SkipWs(string s, ref int i)
        {
            while (i < s.Length && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++;
        }

        // ── 取值辅助：缺字段一律回落默认值，让调用方不用写一堆判空 ──────────

        public static Dictionary<string, object> AsObj(object v) { return v as Dictionary<string, object>; }

        public static List<object> AsArr(object v) { return v as List<object>; }

        public static object Get(Dictionary<string, object> o, string key)
        {
            object v;
            if (o != null && o.TryGetValue(key, out v)) return v;
            return null;
        }

        public static Dictionary<string, object> GetObj(Dictionary<string, object> o, string key)
        {
            return AsObj(Get(o, key));
        }

        public static List<object> GetArr(Dictionary<string, object> o, string key)
        {
            return AsArr(Get(o, key));
        }

        public static string GetStr(Dictionary<string, object> o, string key, string fallback)
        {
            object v = Get(o, key);
            string s = v as string;
            return s == null ? fallback : s;
        }

        /// <summary>
        /// 字符串或数字都当文本读。`date` 这个字段服务端返回的是**数字**（20261202），
        /// 用 GetStr 会拿到空串，而空串在老化计数里意味着「日期没前进」——
        /// 表现是「本机记录」永远停在 1 天，且不会有任何报错。
        /// </summary>
        public static string GetScalarText(Dictionary<string, object> o, string key, string fallback)
        {
            object v = Get(o, key);
            if (v == null) return fallback;
            string s = v as string;
            if (s != null) return s;
            if (v is double) return ((double)v).ToString("0", CultureInfo.InvariantCulture);
            return fallback;
        }

        public static double GetNum(Dictionary<string, object> o, string key, double fallback)
        {
            object v = Get(o, key);
            if (v is double) return (double)v;
            return fallback;
        }

        public static double? GetNumOrNull(Dictionary<string, object> o, string key)
        {
            object v = Get(o, key);
            if (v is double) return (double)v;
            return null;
        }

        public static bool GetBool(Dictionary<string, object> o, string key, bool fallback)
        {
            object v = Get(o, key);
            if (v is bool) return (bool)v;
            return fallback;
        }
    }
}
