using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

// Asks for a name and a description. Stays open with the text when creating the voice fails.
public class VoiceDialog : Form
{
    public readonly TextBox NameBox = new TextBox { MaxLength = 256, Location = new Point(12, 32), Width = 476 };
    public readonly TextBox DescriptionBox = new TextBox { MaxLength = 2000, Multiline = true, ScrollBars = ScrollBars.Vertical, Location = new Point(12, 86), Size = new Size(476, 110) };
    public readonly Button CreateButton = new Button { Text = "创建声音", Size = new Size(90, 28), Location = new Point(302, 372) };
    public readonly Label State = new Label { Location = new Point(12, 308), Size = new Size(476, 58), ForeColor = Color.Firebrick };
    readonly Button cancel = new Button { Text = "取消", Size = new Size(90, 28), Location = new Point(398, 372), DialogResult = DialogResult.Cancel };
    readonly Func<string, string, Task> create;
    bool busy;

    public VoiceDialog(Font font, Func<string, string, Task> create)
    {
        this.create = create;
        Font = font;
        Text = "设计声音";
        ClientSize = new Size(500, 412);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = MinimizeBox = false;
        Controls.AddRange(new Control[] {
            new Label { Text = "名称", AutoSize = true, Location = new Point(12, 10) }, NameBox,
            new Label { Text = "声音描述（成年人的声音；不要模仿真人或虚构角色）", AutoSize = true, Location = new Point(12, 64) }, DescriptionBox,
            new Label { Text = "例如：温暖的成年女声，标准普通话，音高适中，音色柔和，语速不紧不慢。\n\n名称和描述会发给 OpenAI，并保存在你的 OpenAI 项目里。创建免费，每次成功都会多存一个，每个组织最多 100 个。没有试听片段，要打电话才能听到，通话照常收费。", Location = new Point(12, 202), Size = new Size(476, 102) },
            State, CreateButton, cancel });
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        AcceptButton = CreateButton;
        CancelButton = cancel;
        CreateButton.Click += async delegate { await Submit(); };
        // The request can't be taken back, so its answer is always waited for.
        FormClosing += (s, e) => { if (busy) e.Cancel = true; };
    }

    async Task Submit()
    {
        string name = NameBox.Text.Trim();
        string description = DescriptionBox.Text.Replace("\r\n", "\n").Trim();
        if (name == "" || description == "") { State.Text = "请填写名称和描述"; return; }
        SetBusy(true);
        State.Text = "正在创建…";
        string failure = null;
        try { await create(name, description); }
        catch (Exception e) { failure = e.Message; }
        SetBusy(false);
        if (failure == null) Close();
        else State.Text = failure;
    }

    void SetBusy(bool value)
    {
        busy = value;
        NameBox.Enabled = DescriptionBox.Enabled = CreateButton.Enabled = cancel.Enabled = !value;
    }
}
