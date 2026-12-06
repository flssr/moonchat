using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

namespace MondChatUninstall
{
    internal static class Program
    {
        internal static string AppDir;

        [STAThread]
        private static void Main(string[] args)
        {
            AppDir = AppDomain.CurrentDomain.BaseDirectory;

            bool silent = false;
            foreach (string raw in args)
            {
                string a = raw.ToLowerInvariant().TrimStart('/', '-');
                if (a == "s" || a == "silent" || a == "q" || a == "verysilent")
                {
                    silent = true;
                }
            }

            if (silent)
            {
                RunUninstaller(true);
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new UninstallForm());
        }

        internal static bool RunUninstaller(bool silent)
        {
            string exe = Path.Combine(AppDir, "unins000.exe");
            if (!File.Exists(exe))
            {
                if (!silent)
                {
                    MessageBox.Show("找不到卸载组件 unins000.exe，可能已被手动删除。\r\n可以到“设置 → 应用”里再试一次。",
                        "MondChat", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                return false;
            }

            string arguments = silent
                ? "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART"
                : "/SILENT /SUPPRESSMSGBOXES /NORESTART";

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(exe, arguments);
                psi.UseShellExecute = false;
                psi.WorkingDirectory = AppDir;
                Process.Start(psi);
                return true;
            }
            catch (Exception ex)
            {
                if (!silent)
                {
                    MessageBox.Show("启动卸载程序失败：" + ex.Message, "MondChat",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return false;
            }
        }
    }

    internal sealed class UninstallForm : Form
    {
        private readonly float _scale;
        private readonly RoundedButton _stay;
        private readonly RoundedButton _leave;
        private readonly Image _logo;
        private readonly Icon _appIcon;
        private readonly Font _fontBrand;
        private readonly Font _fontSub;
        private readonly Font _fontTitle;
        private readonly Font _fontBody;

        internal UninstallForm()
        {
            using (Graphics screen = Graphics.FromHwnd(IntPtr.Zero))
            {
                _scale = screen.DpiX / 96f;
            }

            Text = "卸载 MondChat";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = true;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.None;
            BackColor = Color.White;
            ClientSize = new Size(S(480), S(300));
            DoubleBuffered = true;
            KeyPreview = true;

            _logo = LoadImage("logo");
            _appIcon = LoadIcon("appicon");
            if (_appIcon != null)
            {
                Icon = _appIcon;
            }

            _fontBrand = MakeFont(18f, FontStyle.Bold);
            _fontSub = MakeFont(9f, FontStyle.Regular);
            _fontTitle = MakeFont(13f, FontStyle.Bold);
            _fontBody = MakeFont(9f, FontStyle.Regular);

            _stay = new RoundedButton();
            _stay.Text = "再想想";
            _stay.Bounds = new Rectangle(S(324), S(232), S(128), S(42));
            _stay.FillColor = Color.FromArgb(238, 240, 247);
            _stay.HoverColor = Color.FromArgb(226, 230, 241);
            _stay.PressColor = Color.FromArgb(214, 219, 234);
            _stay.ForeColor = Color.FromArgb(42, 47, 69);
            _stay.CornerRadius = S(10);
            _stay.Font = MakeFont(10.5f, FontStyle.Bold);
            _stay.Click += delegate { Close(); };
            Controls.Add(_stay);

            _leave = new RoundedButton();
            _leave.Text = "残忍离开";
            _leave.Bounds = new Rectangle(S(184), S(232), S(128), S(42));
            _leave.FillColor = Color.FromArgb(229, 72, 77);
            _leave.HoverColor = Color.FromArgb(207, 58, 63);
            _leave.PressColor = Color.FromArgb(184, 48, 53);
            _leave.ForeColor = Color.White;
            _leave.CornerRadius = S(10);
            _leave.Font = MakeFont(10.5f, FontStyle.Bold);
            _leave.Click += delegate
            {
                if (Program.RunUninstaller(false))
                {
                    Close();
                }
            };
            Controls.Add(_leave);

            ActiveControl = _stay;
        }

        private int S(int value)
        {
            return (int)Math.Round(value * _scale);
        }

        private Font MakeFont(float size, FontStyle style)
        {
            foreach (string name in new string[] { "Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI" })
            {
                try
                {
                    Font f = new Font(name, size, style, GraphicsUnit.Point);
                    if (string.Equals(f.Name, name, StringComparison.OrdinalIgnoreCase))
                    {
                        return f;
                    }
                    f.Dispose();
                }
                catch (Exception)
                {
                }
            }
            return new Font(FontFamily.GenericSansSerif, size, style, GraphicsUnit.Point);
        }

        private static Image LoadImage(string name)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream s = asm.GetManifestResourceStream(name))
            {
                if (s == null)
                {
                    return null;
                }
                return Image.FromStream(s);
            }
        }

        private static Icon LoadIcon(string name)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream s = asm.GetManifestResourceStream(name))
            {
                if (s == null)
                {
                    return null;
                }
                return new Icon(s);
            }
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Escape)
            {
                Close();
                return;
            }
            base.OnKeyDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            int headerHeight = S(96);
            Rectangle header = new Rectangle(0, 0, ClientSize.Width, headerHeight);
            using (LinearGradientBrush brush = new LinearGradientBrush(header,
                Color.FromArgb(10, 15, 38), Color.FromArgb(26, 36, 80), LinearGradientMode.Vertical))
            {
                g.FillRectangle(brush, header);
            }

            if (_logo != null)
            {
                g.DrawImage(_logo, new Rectangle(S(26), S(20), S(56), S(56)));
            }

            using (SolidBrush white = new SolidBrush(Color.White))
            using (SolidBrush lav = new SolidBrush(Color.FromArgb(185, 196, 255)))
            using (SolidBrush dark = new SolidBrush(Color.FromArgb(31, 35, 51)))
            using (SolidBrush gray = new SolidBrush(Color.FromArgb(90, 95, 115)))
            {
                g.DrawString("MondChat", _fontBrand, white, S(100), S(24));
                g.DrawString("卸载向导", _fontSub, lav, S(102), S(60));
                g.DrawString("确定要跟 MondChat 说再见吗？", _fontTitle, dark, S(28), S(122));
                RectangleF body = new RectangleF(S(28), S(158), S(424), S(52));
                g.DrawString("卸载会移除程序文件和桌面、开始菜单的快捷方式；聊天记录、登录状态和本机数据会留在 %APPDATA%\\MondChat，重新安装还能接着用。",
                    _fontBody, gray, body);
            }

            using (Pen accent = new Pen(Color.FromArgb(90, 124, 139, 255), 1f))
            {
                g.DrawLine(accent, S(28), S(214), ClientSize.Width - S(28), S(214));
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_logo != null) _logo.Dispose();
                if (_appIcon != null) _appIcon.Dispose();
                if (_fontBrand != null) _fontBrand.Dispose();
                if (_fontSub != null) _fontSub.Dispose();
                if (_fontTitle != null) _fontTitle.Dispose();
                if (_fontBody != null) _fontBody.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    internal sealed class RoundedButton : Control
    {
        private bool _hover;
        private bool _pressed;

        internal Color FillColor { get; set; }
        internal Color HoverColor { get; set; }
        internal Color PressColor { get; set; }
        internal int CornerRadius { get; set; }

        internal RoundedButton()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
            Cursor = Cursors.Hand;
            TabStop = true;
            FillColor = Color.White;
            HoverColor = Color.White;
            PressColor = Color.White;
            ForeColor = Color.Black;
            CornerRadius = 8;
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            _hover = true;
            Invalidate();
            base.OnMouseEnter(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            _hover = false;
            _pressed = false;
            Invalidate();
            base.OnMouseLeave(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                _pressed = true;
                Focus();
                Invalidate();
            }
            base.OnMouseDown(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            _pressed = false;
            Invalidate();
            base.OnMouseUp(e);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Enter || e.KeyCode == Keys.Space)
            {
                OnClick(EventArgs.Empty);
                e.Handled = true;
                return;
            }
            base.OnKeyDown(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            Color fill = _pressed ? PressColor : (_hover ? HoverColor : FillColor);
            Rectangle rect = new Rectangle(0, 0, Width - 1, Height - 1);
            int radius = Math.Max(2, CornerRadius);
            using (GraphicsPath path = RoundedPath(rect, radius))
            using (SolidBrush brush = new SolidBrush(fill))
            {
                g.FillPath(brush, path);
                if (Focused)
                {
                    using (Pen pen = new Pen(Color.FromArgb(120, 108, 92, 231), 2f))
                    {
                        g.DrawPath(pen, path);
                    }
                }
            }

            TextRenderer.DrawText(g, Text, Font, rect, ForeColor,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
        }

        private static GraphicsPath RoundedPath(Rectangle rect, int radius)
        {
            GraphicsPath path = new GraphicsPath();
            int d = radius * 2;
            if (d > rect.Height) d = rect.Height;
            if (d > rect.Width) d = rect.Width;
            path.AddArc(rect.X, rect.Y, d, d, 180, 90);
            path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
            path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
            path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }
}
