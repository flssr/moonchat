using System;
using System.Drawing;
using System.Windows.Forms;

// Adds a key, or renames and replaces one. A saved key is never shown again.
public class KeyDialog : Form
{
    public readonly TextBox NameBox = new TextBox { MaxLength = 20, Location = new Point(12, 32), Width = 436 };
    public readonly TextBox KeyBox = new TextBox { UseSystemPasswordChar = true, Location = new Point(12, 90), Width = 436 };
    public readonly Label State = new Label { Location = new Point(12, 152), Size = new Size(436, 22), ForeColor = Color.Firebrick };
    public readonly Button SaveButton = new Button { Text = "保存", Location = new Point(292, 180) };

    /// <summary>save(name, key) returns what is wrong, or null.</summary>
    public KeyDialog(Font font, string company, string name, bool isNew, Func<string, string, string> save)
    {
        Font = font;
        Text = (isNew ? "添加 " : "改名或更换 ") + company + " Key";
        ClientSize = new Size(460, 220);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = MinimizeBox = false;
        NameBox.Text = name;
        var cancel = new Button { Text = "取消", Location = new Point(373, 180), DialogResult = DialogResult.Cancel };
        Controls.AddRange(new Control[] {
            new Label { Text = "名字，例如“语音合成”或“实时视频”", AutoSize = true, Location = new Point(12, 10) }, NameBox,
            new Label { Text = isNew ? "Key" : "新的 Key（只改名字就留空）", AutoSize = true, Location = new Point(12, 68) }, KeyBox,
            new Label { Text = "只保存在这台电脑的 Windows 凭据管理器，只发给 " + company + "。", AutoSize = true, Location = new Point(12, 124) },
            State, SaveButton, cancel });
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        AcceptButton = SaveButton;
        CancelButton = cancel;
        SaveButton.Click += delegate
        {
            string problem = save(NameBox.Text, KeyBox.Text);
            State.Text = problem;
            if (problem == null) DialogResult = DialogResult.OK;
        };
    }
}
