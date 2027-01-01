using System.Diagnostics;
using System.Windows.Forms;

// The call window of this AI that no longer answers. It may still be in a call, so the user decides.
public static class StuckWindow
{
    /// <summary>True when that program has ended and this one can open the window.</summary>
    public static bool Replace(int[] programs, bool ask)
    {
        const string Question = "上次的通话窗口没有响应。要关闭它，重新打开吗？\n\n如果它还在通话，那次通话会断开。";
        if (ask && MessageBox.Show(Question, "视频通话", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button1, MessageBoxOptions.DefaultDesktopOnly) != DialogResult.Yes) return false;
        foreach (int id in programs)
        {
            try
            {
                using (var program = Process.GetProcessById(id))
                {
                    program.Kill();
                    if (!program.WaitForExit(5000)) return false;
                }
            }
            catch (System.ArgumentException) { } // ended by itself meanwhile
        }
        return true;
    }
}
