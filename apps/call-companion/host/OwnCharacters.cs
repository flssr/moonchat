using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// A character the user brought along. Saved as character.json next to the copy of its files.
public class OwnCharacter
{
    public string id = "";
    public string name = "";
    public string kind = ""; // "layered", "png" or "vrm"
    public double zoom = 1, y = 0; // how it is framed
    public bool swapped = false; // PNG: the mouth's open and closed pictures are the other way round
    public string[] files = new string[0]; // paths under files/, not saved
}

public class ImportException : Exception { public ImportException(string message) : base(message) { } }

/// <summary>
/// Copies characters into a folder of its own, one subfolder each. The files come from anyone: only known kinds of files are
/// copied, sizes are limited, archives can't write elsewhere, and nothing is ever run.
/// </summary>
public class OwnCharacters
{
    const int MostFiles = 2048;
    const long MostBytes = 256L * 1024 * 1024; // as in the player
    const int MostPortraitBytes = 1024 * 1024;
    const string Id = "^own-[0-9a-f]{12}$";
    static readonly string[] Pictures = { ".png", ".jpg", ".jpeg", ".webp" };
    static readonly string[] Single = { ".livliv", ".psd", ".k2d", ".mbtk", ".vrm" };
    static readonly string[] Useful = Pictures.Concat(Single).Concat(new[] { ".json", ".txt", ".js" }).ToArray(); // model.js is read as data
    static readonly string[] Live2D = { ".moc3", ".moc", ".cmo3", ".can3", ".model3.json" };
    public const string PickFilter = "角色文件|*.vrm;*.livliv;*.psd;*.k2d;*.mbtk;*.zip;*.png;*.jpg;*.jpeg;*.webp|所有文件|*.*";
    public const string Live2DAnswer = "这是标准 Live2D 模型，目前还不支持。读取它需要 Live2D 公司的专有组件 Cubism Core，这里没有使用。可以改用 VRM、分层 PSD、.livliv 或 .k2d。";

    readonly string root;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();

    /// <summary>tidy: delete the copies whose import wasn't finished.</summary>
    public OwnCharacters(string root, bool tidy)
    {
        this.root = root;
        Directory.CreateDirectory(root);
        if (!tidy) return;
        foreach (string folder in Directory.GetDirectories(root)) if (IsId(Path.GetFileName(folder)) && !File.Exists(Path.Combine(folder, "character.json"))) Directory.Delete(folder, true);
    }

    public static bool IsId(string id) { return id != null && Regex.IsMatch(id, Id); }

    public string Portrait(string id) { return Path.Combine(root, id, "portrait.webp"); }

    public bool Has(string id) { return IsId(id) && File.Exists(Path.Combine(root, id, "character.json")); }

    public List<OwnCharacter> All()
    {
        var all = new List<OwnCharacter>();
        foreach (var folder in new DirectoryInfo(root).GetDirectories().Where(d => Has(d.Name)).OrderBy(d => d.CreationTimeUtc))
        {
            try
            {
                var one = json.Deserialize<OwnCharacter>(File.ReadAllText(Path.Combine(folder.FullName, "character.json")));
                one.id = folder.Name;
                one.files = Files(folder.Name);
                all.Add(one);
            }
            catch (Exception) { } // a damaged one is left out and left alone
        }
        return all;
    }

    /// <summary>Copies what the user picked: one file, a few pictures, or a folder. It isn't kept until Save.</summary>
    public OwnCharacter Copy(string[] picked)
    {
        string id = "own-" + Guid.NewGuid().ToString("N").Substring(0, 12);
        string target = Path.Combine(root, id, "files");
        try
        {
            Directory.CreateDirectory(target);
            bool folder = picked.Length == 1 && Directory.Exists(picked[0]);
            if (folder) CopyFolder(picked[0], target);
            else if (picked.Length == 1 && Extension(picked[0]) == ".zip") Unpack(picked[0], target);
            else CopyFiles(picked, target);
            var files = Files(id);
            if (files.Length == 0) throw new ImportException("里面没有能用的文件。" + Supported);
            string first = Path.GetFileName(picked[0].TrimEnd('\\', '/'));
            return new OwnCharacter { id = id, files = files, name = folder ? first : Path.GetFileNameWithoutExtension(first) };
        }
        catch (Exception e)
        {
            Discard(id);
            if (e is ImportException) throw;
            if (e is InvalidDataException) throw new ImportException("这个压缩包打不开：文件损坏，或者用了不支持的压缩方式。");
            throw new ImportException("没能复制：" + e.Message);
        }
    }

    public const string Supported = "支持 .vrm、.livliv、分层 .psd、.k2d、角色包的文件夹或 ZIP，以及闭嘴、张嘴两张图片。";

    void CopyFiles(string[] picked, string target)
    {
        if (picked.Any(IsLive2D)) throw new ImportException(Live2DAnswer);
        foreach (string file in picked) if (!Useful.Contains(Extension(file))) throw new ImportException("不支持 " + Shown(Path.GetFileName(file)) + "。" + Supported);
        if (picked.Any(f => Single.Contains(Extension(f))) && picked.Length > 1) throw new ImportException("一次导入一个角色。");
        if (picked.Length > 4 || !picked.All(f => Single.Contains(Extension(f)) || Pictures.Contains(Extension(f)))) throw new ImportException("这个角色由多个文件组成，请选择整个文件夹，或者把它压缩成 ZIP。");
        long total = 0;
        foreach (string file in picked)
        {
            total += new FileInfo(file).Length;
            CheckSize(1, total);
            File.Copy(file, Path.Combine(target, Path.GetFileName(file)));
        }
    }

    void CopyFolder(string source, string target)
    {
        var found = new List<FileInfo>();
        var folders = new Stack<DirectoryInfo>(new[] { new DirectoryInfo(source) });
        while (folders.Count > 0)
        {
            var folder = folders.Pop();
            foreach (var file in folder.GetFiles()) found.Add(file);
            // Not through links, which may lead anywhere, or round in circles.
            foreach (var inner in folder.GetDirectories()) if ((inner.Attributes & FileAttributes.ReparsePoint) == 0) folders.Push(inner);
            if (found.Count > MostFiles) CheckSize(found.Count, 0);
        }
        int start = new DirectoryInfo(source).FullName.TrimEnd('\\').Length + 1;
        RefuseLive2D(found.Select(f => f.Name));
        var wanted = found.Where(f => Useful.Contains(Extension(f.Name))).ToList();
        CheckSize(wanted.Count, wanted.Sum(f => f.Length));
        foreach (var file in wanted) file.CopyTo(Target(target, file.FullName.Substring(start)));
    }

    void Unpack(string archive, string target)
    {
        using (var zip = new ZipArchive(File.OpenRead(archive), ZipArchiveMode.Read))
        {
            CheckSize(zip.Entries.Count, 0);
            RefuseLive2D(zip.Entries.Select(e => e.Name));
            long total = 0;
            var buffer = new byte[81920];
            foreach (var entry in zip.Entries.Where(e => e.Name != "" && !e.FullName.StartsWith("__MACOSX/") && Useful.Contains(Extension(e.Name))))
            {
                using (var from = entry.Open())
                using (var to = new FileStream(Target(target, entry.FullName), FileMode.CreateNew))
                {
                    int read;
                    // Counted while unpacking: the sizes an archive states may be wrong.
                    while ((read = from.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        CheckSize(0, total += read);
                        to.Write(buffer, 0, read);
                    }
                }
            }
        }
    }

    /// <summary>Where a file goes, inside of target and nowhere else.</summary>
    static string Target(string target, string relative)
    {
        var parts = relative.Replace('\\', '/').Split('/');
        bool fine = relative.Length <= 180 && parts.All(p => p != "" && p != "." && p != ".." && p.IndexOfAny(Path.GetInvalidFileNameChars()) < 0
            && !p.EndsWith(".") && !p.EndsWith(" ") && !Regex.IsMatch(p, @"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", RegexOptions.IgnoreCase));
        if (!fine) throw new ImportException("里面有不能用的文件名：" + Shown(relative));
        string path = Path.GetFullPath(Path.Combine(target, Path.Combine(parts)));
        if (!path.StartsWith(Path.GetFullPath(target) + "\\", StringComparison.OrdinalIgnoreCase)) throw new ImportException("里面有不能用的文件名：" + Shown(relative));
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        return path;
    }

    static void CheckSize(int files, long bytes)
    {
        if (files > MostFiles) throw new ImportException("文件太多，最多 " + MostFiles + " 个。");
        if (bytes > MostBytes) throw new ImportException("文件太大，解压后最多 256 MB。");
    }

    static bool IsLive2D(string name) { return Live2D.Any(e => name.EndsWith(e, StringComparison.OrdinalIgnoreCase)); }

    static void RefuseLive2D(IEnumerable<string> names)
    {
        string[] lists = { "rig.json", "rig_manifest.json", "rig_config.json", "model.js", "model.json" };
        var all = names.ToList();
        if (all.Any(IsLive2D) && !all.Any(n => lists.Contains(n.ToLowerInvariant()))) throw new ImportException(Live2DAnswer);
    }

    static string Extension(string file) { return Path.GetExtension(file).ToLowerInvariant(); }

    static string Shown(string name) { return name.Length > 60 ? name.Substring(0, 60) + "…" : name; }

    string[] Files(string id)
    {
        string folder = Path.Combine(root, id, "files");
        return Directory.GetFiles(folder, "*", SearchOption.AllDirectories).Select(f => f.Substring(folder.Length + 1).Replace('\\', '/')).OrderBy(f => f, StringComparer.Ordinal).ToArray();
    }

    /// <summary>portrait and soft: WebP pictures the page has drawn of it, as base64, or null to keep the ones there are.</summary>
    public void Save(string id, string name, string kind, double zoom, double y, bool swapped, string portrait, string soft)
    {
        if (!IsId(id) || !Directory.Exists(Path.Combine(root, id, "files"))) throw new ImportException("这个角色的文件已经不在了。");
        name = new string((name ?? "").Where(c => !char.IsControl(c)).ToArray()).Trim();
        if (name.Length > 30) name = name.Substring(0, 30);
        if (Array.IndexOf(new[] { "layered", "png", "vrm" }, kind) < 0) throw new ImportException("不认识的角色类型。");
        if (double.IsNaN(zoom) || double.IsInfinity(zoom) || double.IsNaN(y) || double.IsInfinity(y)) { zoom = 1; y = 0; }
        SavePicture(id, "portrait.webp", portrait);
        SavePicture(id, "portrait-soft.webp", soft);
        var saved = new { name = name == "" ? "我的角色" : name, kind = kind, zoom = Math.Min(20, Math.Max(0.1, zoom)), y = Math.Min(20, Math.Max(-20, y)), swapped = swapped };
        File.WriteAllText(Path.Combine(root, id, "character.json"), json.Serialize(saved));
    }

    void SavePicture(string id, string file, string base64)
    {
        if (base64 == null) return;
        var bytes = base64.Length > MostPortraitBytes * 4 / 3 ? new byte[0] : Convert.FromBase64String(base64);
        bool webp = bytes.Length > 12 && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F' && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P';
        if (!webp) throw new ImportException("头像没有画出来。");
        File.WriteAllBytes(Path.Combine(root, id, file), bytes);
    }

    /// <summary>Deletes a copy that was never saved.</summary>
    public void Discard(string id) { if (IsId(id) && !Has(id)) Delete(id); }

    public void Remove(string id) { if (Has(id)) Delete(id); }

    void Delete(string id)
    {
        string folder = Path.Combine(root, id);
        if (Directory.Exists(folder)) Directory.Delete(folder, true);
    }
}
