using System;
using System.Windows.Forms;
using Microsoft.Win32;

namespace IndexFloat
{
    /// <summary>
    /// 开机自启。写 HKCU 而不是 HKLM：不需要管理员权限，也不会每次开机弹 UAC。
    ///
    /// 值的格式必须是带引号的完整 exe 路径 —— 路径里有空格（`Program Files`、
    /// 用户名里带空格）而不加引号时，Windows 会把前半段当程序名，静默启动失败。
    /// </summary>
    static class AutoStart
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string AppName = "IndexDeviationFloat";

        public static bool IsEnabled()
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunKey, false))
                {
                    return k != null && k.GetValue(AppName) != null;
                }
            }
            catch (Exception)
            {
                return false;
            }
        }

        /// <summary>返回是否成功 —— 失败时菜单勾选状态不该跟着变。</summary>
        public static bool SetEnabled(bool on)
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunKey, true))
                {
                    if (k == null) return false;
                    if (on) k.SetValue(AppName, "\"" + Application.ExecutablePath + "\"");
                    else k.DeleteValue(AppName, false);
                }
                FloatForm.Log("autostart set " + (on ? "on" : "off") + " -> " + Application.ExecutablePath);
                return true;
            }
            catch (Exception ex)
            {
                FloatForm.Log("autostart failed: " + ex.Message);
                return false;
            }
        }
    }
}
