// opex Setup: the Windows installer and uninstaller, one small program.
//
// The packed app (electron-builder's win-unpacked folder) is a zip appended to this exe, followed
// by its length and the marker "OPEXPAY1" (scripts/build-installer.mjs). Setup unpacks it with
// real progress, closes a running opex cleanly first (`opex.exe --quit`), writes the shortcuts,
// the first-run server settings and the Apps & features entry, and copies itself (without the
// payload) next to opex as the uninstaller.
//
// Written for the C# 5 compiler that ships with Windows (.NET Framework 4.8): no newer syntax.
//
// "Uninstall opex.exe" opened by hand uninstalls too (with its window); silent runs (/auto) log to
// %APPDATA%\opex\setup-log.txt.
//
// Switches: /uninstall (the copy in the install folder), /test-root:<dir> (everything under that
// folder instead of AppData, Start menu, desktop and registry; nothing is started, what would be
// is written to started.txt), /auto (no window, defaults; updates and tests), /dir:<path>,
// /player:0, /delete-data, /serversetup, /noserver (don't start the server afterwards: the
// Player updating itself on a PC that doesn't run one).
//
// After installing, the Player is opened again if Setup closed it (it leaves a note saying so
// when the installer's --quit closes it), so an update doesn't lose your place.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;

[assembly: AssemblyTitle("opex Setup")]
[assembly: AssemblyProduct("opex")]
[assembly: AssemblyCompany("opex")]
[assembly: AssemblyCopyright("Copyright (c) 2026 syhros and contributors")]

namespace OpexSetup
{
    // ── Where things go (a sandbox under /test-root) ───────────────────────────────────────
    static class Env
    {
        public static string TestRoot;
        public static bool Test { get { return TestRoot != null; } }
        public const string Exe = "opex.exe";
        public const string Uninstaller = "Uninstall opex.exe";
        public const string Manifest = "opex-install.txt";

        static string Sandboxed(string sub, Environment.SpecialFolder real)
        {
            return Test ? Path.Combine(TestRoot, sub) : Environment.GetFolderPath(real);
        }
        public static string AppData { get { return Sandboxed(@"AppData\Roaming", Environment.SpecialFolder.ApplicationData); } }
        public static string LocalAppData { get { return Sandboxed(@"AppData\Local", Environment.SpecialFolder.LocalApplicationData); } }
        public static string StartMenu { get { return Sandboxed("StartMenu", Environment.SpecialFolder.Programs); } }
        public static string Desktop { get { return Sandboxed("Desktop", Environment.SpecialFolder.DesktopDirectory); } }
        public static string TraySettings { get { return Path.Combine(AppData, "opex", "tray", "server-settings.json"); } }
        /// Left by the Player when the installer closes it; Setup opens it again afterwards.
        public static string ReopenNote { get { return Path.Combine(AppData, "opex", "reopen-player"); } }
        /// What the last silent run (/auto: updates) did, since it has no window to show an error in.
        public static string SetupLog { get { return Path.Combine(AppData, "opex", "setup-log.txt"); } }
        public static string DefaultInstallDir { get { return Path.Combine(LocalAppData, "Programs", "opex"); } }
        public static string DefaultDataDir { get { return Path.Combine(AppData, "opex", "server"); } }

        public static string Norm(string p)
        {
            try { return Path.GetFullPath(p).TrimEnd('\\'); } catch { return (p ?? "").TrimEnd('\\'); }
        }
        public static bool Same(string a, string b) { return string.Equals(Norm(a), Norm(b), StringComparison.OrdinalIgnoreCase); }
        public static string Gb(long bytes)
        {
            if (bytes >= 1L << 30) return (bytes / (double)(1L << 30)).ToString("0.0") + " GB";
            return Math.Max(1, bytes >> 20) + " MB";
        }
    }

    // ── The Apps & features entry (a file in the sandbox) ─────────────────────────────────
    static class Reg
    {
        const string Uninstall = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";
        const string Key = Uninstall + @"\opex";
        static string File { get { return Path.Combine(Env.TestRoot, "registry.txt"); } }

        public static void Write(Dictionary<string, object> values)
        {
            if (Env.Test)
            {
                System.IO.File.WriteAllLines(File, values.Select(kv => kv.Key + "=" + kv.Value));
                return;
            }
            using (var k = Registry.CurrentUser.CreateSubKey(Key))
            {
                foreach (var kv in values)
                {
                    if (kv.Value is int) k.SetValue(kv.Key, kv.Value, RegistryValueKind.DWord);
                    else k.SetValue(kv.Key, kv.Value.ToString());
                }
            }
        }

        public static string Read(string name)
        {
            if (Env.Test)
            {
                if (!System.IO.File.Exists(File)) return null;
                foreach (var line in System.IO.File.ReadAllLines(File))
                    if (line.StartsWith(name + "=")) return line.Substring(name.Length + 1);
                return null;
            }
            using (var k = Registry.CurrentUser.OpenSubKey(Key))
            {
                return k == null ? null : k.GetValue(name) as string;
            }
        }

        /// The folder opex is already installed in, or null. Registry entries can be missing (an
        /// install from an older installer, or one copied by hand), so this also looks at the
        /// opex that's running and at where the Start menu shortcuts point. Each answer must
        /// really hold opex.exe.
        public static string FindInstallDir()
        {
            var candidates = new List<string> { Read("InstallLocation") };
            if (!Env.Test)
            {
                candidates.AddRange(Sys.RunningOpexDirs());
                candidates.AddRange(OldEntries().Select(o => o.Value));
            }
            foreach (var lnk in new[] { "opex Server.lnk", "opex Player.lnk" })
                candidates.Add(Sys.ShortcutTargetDir(Path.Combine(Env.StartMenu, lnk)));
            if (!Env.Test) candidates.Add(Sys.ShortcutTargetDir(Path.Combine(Env.Desktop, "opex Player.lnk")));
            foreach (var dir in candidates)
                if (!string.IsNullOrEmpty(dir) && System.IO.File.Exists(Path.Combine(dir, Env.Exe)) && Sys.ProblemWithInstallDir(dir) == null) return Env.Norm(dir);
            return null;
        }

        /// The folder in an uninstall command or icon path: "E:\opex\Uninstall opex.exe" /currentuser → E:\opex.
        static string DirOf(string command)
        {
            if (string.IsNullOrEmpty(command)) return null;
            var m = Regex.Match(command, "^\\s*\"([^\"]+)\"|^\\s*([^,\"]+?\\.exe)", RegexOptions.IgnoreCase);
            if (!m.Success) return null;
            var path = m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value;
            try { return Path.GetDirectoryName(path); } catch { return null; }
        }

        /// NSIS entries for opex: { key name, install folder }. electron-builder's don't always
        /// record InstallLocation, so the folder can come from the uninstaller's or icon's path.
        static IEnumerable<KeyValuePair<string, string>> OldEntries()
        {
            var found = new List<KeyValuePair<string, string>>();
            using (var root = Registry.CurrentUser.OpenSubKey(Uninstall))
            {
                if (root == null) return found;
                foreach (var name in root.GetSubKeyNames())
                {
                    if (name == "opex") continue;
                    using (var k = root.OpenSubKey(name))
                    {
                        if (k == null) continue;
                        var display = k.GetValue("DisplayName") as string;
                        var un = k.GetValue("UninstallString") as string;
                        if (display == null || un == null || !display.StartsWith("opex", StringComparison.OrdinalIgnoreCase)
                            || un.IndexOf(Env.Uninstaller, StringComparison.OrdinalIgnoreCase) < 0) continue;
                        var dir = k.GetValue("InstallLocation") as string;
                        if (string.IsNullOrEmpty(dir)) dir = DirOf(un);
                        if (string.IsNullOrEmpty(dir)) dir = DirOf(k.GetValue("DisplayIcon") as string);
                        if (!string.IsNullOrEmpty(dir)) found.Add(new KeyValuePair<string, string>(name, dir));
                    }
                }
            }
            return found;
        }

        /// After installing over the old NSIS install: its entry would be a second "opex" in the list.
        public static void RemoveOldEntries(string dir)
        {
            if (Env.Test) return;
            foreach (var old in OldEntries().ToList())
                if (Env.Same(old.Value, dir))
                    try { Registry.CurrentUser.DeleteSubKeyTree(Uninstall + "\\" + old.Key, false); } catch { }
        }

        public static void Delete()
        {
            if (Env.Test)
            {
                if (System.IO.File.Exists(File)) System.IO.File.Delete(File);
                return;
            }
            try { Registry.CurrentUser.DeleteSubKeyTree(Key, false); } catch { }
            using (var run = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
            {
                if (run == null) return;
                foreach (var v in new[] { "opex Server", "com.opex.desktop", "com.opex.server" }) run.DeleteValue(v, false);
            }
        }
    }

    // ── The appended zip ─────────────────────────────────────────────────────────────────
    sealed class SubStream : Stream
    {
        readonly Stream inner;
        readonly long start, length;
        long pos;
        public SubStream(Stream inner, long start, long length) { this.inner = inner; this.start = start; this.length = length; }
        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return length; } }
        public override long Position { get { return pos; } set { pos = value; } }
        public override void Flush() { }
        public override int Read(byte[] buffer, int offset, int count)
        {
            long left = length - pos;
            if (left <= 0) return 0;
            if (count > left) count = (int)left;
            inner.Position = start + pos;
            int n = inner.Read(buffer, offset, count);
            pos += n;
            return n;
        }
        public override long Seek(long offset, SeekOrigin origin)
        {
            if (origin == SeekOrigin.Begin) pos = offset;
            else if (origin == SeekOrigin.Current) pos += offset;
            else pos = length + offset;
            return pos;
        }
        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
        protected override void Dispose(bool disposing) { if (disposing) inner.Dispose(); base.Dispose(disposing); }
    }

    static class Payload
    {
        static string Self { get { return Assembly.GetExecutingAssembly().Location; } }

        static bool Locate(FileStream fs, out long start, out long length)
        {
            start = 0;
            length = 0;
            if (fs.Length < 16) return false;
            var b = new byte[16];
            fs.Seek(-16, SeekOrigin.End);
            int got = 0;
            while (got < 16) { int n = fs.Read(b, got, 16 - got); if (n <= 0) return false; got += n; }
            if (Encoding.ASCII.GetString(b, 8, 8) != "OPEXPAY1") return false;
            length = BitConverter.ToInt64(b, 0);
            start = fs.Length - 16 - length;
            return start > 0 && length > 0;
        }

        public static bool Present()
        {
            using (var fs = new FileStream(Self, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                long s, l;
                return Locate(fs, out s, out l);
            }
        }

        public static ZipArchive Open()
        {
            var fs = new FileStream(Self, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            long s, l;
            if (!Locate(fs, out s, out l)) { fs.Dispose(); throw new InvalidDataException("This copy of opex Setup is incomplete: download it again."); }
            return new ZipArchive(new SubStream(fs, s, l), ZipArchiveMode.Read);
        }

        /// How much the unpacked app takes.
        public static long Size()
        {
            try { using (var z = Open()) return z.Entries.Sum(e => e.Length); } catch { return 0; }
        }

        /// This program without the payload: the uninstaller.
        public static void WriteProgram(string dest)
        {
            using (var fs = new FileStream(Self, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var o = new FileStream(dest, FileMode.Create, FileAccess.Write))
            {
                long s, l;
                long keep = Locate(fs, out s, out l) ? s : fs.Length;
                fs.Position = 0;
                var buf = new byte[1 << 16];
                while (keep > 0)
                {
                    int n = fs.Read(buf, 0, (int)Math.Min(buf.Length, keep));
                    if (n <= 0) break;
                    o.Write(buf, 0, n);
                    keep -= n;
                }
            }
        }
    }

    // ── Processes, shortcuts, files ───────────────────────────────────────────────────────
    static class Sys
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder name, ref int size);
        [DllImport("kernel32.dll")]
        static extern bool CloseHandle(IntPtr h);

        static string ImagePath(int pid)
        {
            IntPtr h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
            if (h == IntPtr.Zero) return null;
            try
            {
                var sb = new StringBuilder(1024);
                int size = sb.Capacity;
                return QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : null;
            }
            finally { CloseHandle(h); }
        }

        /// Folders that a running opex.exe was started from.
        public static IEnumerable<string> RunningOpexDirs()
        {
            var dirs = new List<string>();
            foreach (var p in Process.GetProcessesByName("opex"))
            {
                var path = ImagePath(p.Id);
                if (path != null && string.Equals(Path.GetFileName(path), Env.Exe, StringComparison.OrdinalIgnoreCase))
                    dirs.Add(Path.GetDirectoryName(path));
            }
            return dirs.Distinct(StringComparer.OrdinalIgnoreCase);
        }

        /// The folder a shortcut's program is in, or null.
        public static string ShortcutTargetDir(string lnk)
        {
            if (!File.Exists(lnk)) return null;
            try
            {
                var t = Type.GetTypeFromProgID("WScript.Shell");
                object shell = Activator.CreateInstance(t);
                try
                {
                    object sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                    var target = sc.GetType().InvokeMember("TargetPath", BindingFlags.GetProperty, null, sc, null) as string;
                    Marshal.FinalReleaseComObject(sc);
                    return string.IsNullOrEmpty(target) ? null : Path.GetDirectoryName(target);
                }
                finally { Marshal.FinalReleaseComObject(shell); }
            }
            catch { return null; }
        }

        /// Why opex can't go in this folder, or null. Its library data folder holds the database,
        /// artwork and thumbnails; mixing the program in makes both hard to remove or move.
        public static string ProblemWithInstallDir(string dir)
        {
            var d = Env.Norm(dir);
            if (File.Exists(Path.Combine(d, "opex.db")) || Env.Same(d, DataDir()))
                return "That's where opex keeps your library data (" + d + "). Choose a different folder for the program, such as " + Path.Combine(Path.GetPathRoot(d) ?? "C:\\", "Apps", "opex") + ".";
            return null;
        }

        /// A program folder outside the user's profile (D:\opex) inherits its drive's permissions,
        /// which on a second drive usually let every account on the PC change files. opex runs
        /// what is in this folder (Node, the server, ffmpeg, mpv), so another account could swap
        /// in its own code. Keep it to this account, SYSTEM and Administrators.
        public static void LockToThisAccount(string dir, Action<string> say)
        {
            var d = Env.Norm(dir);
            var home = Env.Norm(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
            if (d.StartsWith(@"\\") || Env.Same(d, home) || d.StartsWith(home + "\\", StringComparison.OrdinalIgnoreCase)) return;
            try
            {
                var acl = new System.Security.AccessControl.DirectorySecurity();
                acl.SetAccessRuleProtection(true, false);
                var everything = System.Security.AccessControl.InheritanceFlags.ContainerInherit | System.Security.AccessControl.InheritanceFlags.ObjectInherit;
                var who = new System.Security.Principal.IdentityReference[]
                {
                    System.Security.Principal.WindowsIdentity.GetCurrent().User,
                    new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.LocalSystemSid, null),
                    new System.Security.Principal.SecurityIdentifier(System.Security.Principal.WellKnownSidType.BuiltinAdministratorsSid, null),
                };
                foreach (var id in who)
                    acl.AddAccessRule(new System.Security.AccessControl.FileSystemAccessRule(id, System.Security.AccessControl.FileSystemRights.FullControl, everything,
                        System.Security.AccessControl.PropagationFlags.None, System.Security.AccessControl.AccessControlType.Allow));
                Directory.SetAccessControl(d, acl);
            }
            catch (Exception e) { say("Couldn't limit who can change " + d + ": " + e.Message); }
        }

        /// Programs running from the install folder: opex, its server (Node), ffmpeg, mpv.
        public static List<Process> RunningFrom(string dir)
        {
            var prefix = Env.Norm(dir) + "\\";
            int self = Process.GetCurrentProcess().Id;
            var list = new List<Process>();
            foreach (var p in Process.GetProcesses())
            {
                if (p.Id == self) continue;
                var path = ImagePath(p.Id);
                if (path != null && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) list.Add(p);
            }
            return list;
        }

        static bool WaitGone(string dir, int ms)
        {
            var until = DateTime.UtcNow.AddMilliseconds(ms);
            while (DateTime.UtcNow < until)
            {
                if (RunningFrom(dir).Count == 0) return true;
                Thread.Sleep(300);
            }
            return RunningFrom(dir).Count == 0;
        }

        /// Ask opex to quit (the server stops cleanly), then end whatever is left.
        public static void CloseOpex(string dir, Action<string> log)
        {
            if (RunningFrom(dir).Count == 0) return;
            var exe = Path.Combine(dir, Env.Exe);
            if (File.Exists(exe))
            {
                log("Asking opex to close");
                foreach (var args in new[] { "--server --quit", "--quit" })
                {
                    try { Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = dir }); }
                    catch { }
                }
            }
            if (WaitGone(dir, 20000)) return;
            foreach (var p in RunningFrom(dir))
            {
                log("Ending " + p.ProcessName);
                try { p.Kill(); p.WaitForExit(5000); } catch { }
            }
            if (!WaitGone(dir, 5000)) throw new Exception("opex is still running and couldn’t be closed. Quit it from its tray icon, then try again.");
        }

        public static void Shortcut(string lnk, string target, string args, string description)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(lnk));
            var t = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(t);
            try
            {
                object sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                var st = sc.GetType();
                st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
                st.InvokeMember("Arguments", BindingFlags.SetProperty, null, sc, new object[] { args });
                st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { Path.GetDirectoryName(target) });
                st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { target + ",0" });
                st.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { description });
                st.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
                Marshal.FinalReleaseComObject(sc);
            }
            finally { Marshal.FinalReleaseComObject(shell); }
        }

        public static void DeleteFile(string p) { try { if (File.Exists(p)) File.Delete(p); } catch { } }

        /// Remove empty folders under (and including) dir, deepest first.
        public static void RemoveEmptyDirs(string dir, bool includeSelf)
        {
            if (!Directory.Exists(dir)) return;
            foreach (var d in Directory.GetDirectories(dir)) RemoveEmptyDirs(d, true);
            if (includeSelf && !Directory.EnumerateFileSystemEntries(dir).Any())
                try { Directory.Delete(dir); } catch { }
        }

        public static string Json(string s) { return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\""; }

        /// The data folder the server uses (from the tray's settings), or the default.
        public static string DataDir()
        {
            try
            {
                var m = Regex.Match(File.ReadAllText(Env.TraySettings), "\"dataDir\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                if (m.Success) return Regex.Unescape(m.Groups[1].Value);
            }
            catch { }
            return Env.DefaultDataDir;
        }
    }

    // ── The modern Windows folder picker ──────────────────────────────────────────────────
    static class FolderPicker
    {
        [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
        class FileOpenDialog { }

        [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog
        {
            [PreserveSig] int Show(IntPtr parent);
            void SetFileTypes(uint c, IntPtr specs);
            void SetFileTypeIndex(uint i);
            void GetFileTypeIndex(out uint i);
            void Advise(IntPtr sink, out uint cookie);
            void Unadvise(uint cookie);
            void SetOptions(uint fos);
            void GetOptions(out uint fos);
            void SetDefaultFolder(IShellItem si);
            void SetFolder(IShellItem si);
            void GetFolder(out IShellItem si);
            void GetCurrentSelection(out IShellItem si);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
            void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void GetResult(out IShellItem si);
        }

        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
            void GetParent(out IShellItem ppsi);
            void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
        static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItem item);

        public static string Pick(Window owner, string title, string start)
        {
            var dlg = (IFileDialog)new FileOpenDialog();
            try
            {
                dlg.SetOptions(0x20 | 0x40 | 0x800); // pick folders, file system only, path must exist
                dlg.SetTitle(title);
                var dir = start;
                while (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) dir = Path.GetDirectoryName(dir);
                if (!string.IsNullOrEmpty(dir))
                {
                    try
                    {
                        IShellItem si;
                        SHCreateItemFromParsingName(dir, IntPtr.Zero, typeof(IShellItem).GUID, out si);
                        dlg.SetFolder(si);
                    }
                    catch { }
                }
                if (dlg.Show(new WindowInteropHelper(owner).Handle) != 0) return null;
                IShellItem result;
                dlg.GetResult(out result);
                string path;
                result.GetDisplayName(0x80058000, out path); // SIGDN_FILESYSPATH
                return path;
            }
            finally { Marshal.FinalReleaseComObject(dlg); }
        }
    }

    // ── Installing ───────────────────────────────────────────────────────────────────────
    sealed class Options
    {
        public string Dir;
        public bool Player = true;
        public bool SetupServer;
        public int Port = 6739;
        public string DataDir;
        public string CacheDir = "";
        public bool Network;
    }

    sealed class Work
    {
        public long Done, Total;
        public string Status = "";
        public readonly ConcurrentQueue<string> Log = new ConcurrentQueue<string>();
        public void Say(string line) { Log.Enqueue(line); }
    }

    static class Installer
    {
        public static void Run(Options o, Work w)
        {
            var dir = Env.Norm(o.Dir);
            var problem = Sys.ProblemWithInstallDir(dir);
            if (problem != null) throw new InvalidOperationException(problem);
            w.Status = "Closing opex";
            Sys.CloseOpex(dir, w.Say);
            Directory.CreateDirectory(dir);
            Sys.LockToThisAccount(dir, w.Say);
            var manifest = Path.Combine(dir, Env.Manifest);
            var before = File.Exists(manifest) ? new HashSet<string>(File.ReadAllLines(manifest), StringComparer.OrdinalIgnoreCase) : new HashSet<string>();
            var files = new List<string>();
            var prefix = dir + "\\";

            w.Status = "Copying files";
            using (var zip = Payload.Open())
            {
                w.Total = zip.Entries.Sum(e => e.Length);
                // If this stops partway, the uninstaller still knows every file that may be here.
                WriteManifest(manifest, before.Concat(zip.Entries.Where(e => !e.FullName.EndsWith("/")).Select(e => e.FullName.Replace('/', '\\')))
                    .Distinct(StringComparer.OrdinalIgnoreCase));
                var buf = new byte[1 << 20];
                foreach (var entry in zip.Entries)
                {
                    var rel = entry.FullName.Replace('/', '\\');
                    var dest = Path.GetFullPath(Path.Combine(dir, rel));
                    if (!dest.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Unexpected file in the package: " + rel);
                    if (rel.EndsWith("\\")) { Directory.CreateDirectory(dest); continue; }
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    for (int attempt = 0; ; attempt++)
                    {
                        long start = w.Done;
                        try
                        {
                            using (var src = entry.Open())
                            using (var o2 = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None))
                            {
                                int n;
                                while ((n = src.Read(buf, 0, buf.Length)) > 0)
                                {
                                    o2.Write(buf, 0, n);
                                    w.Done += n;
                                }
                            }
                            break;
                        }
                        catch (IOException e)
                        {
                            w.Done = start;
                            if (attempt >= 4) throw new IOException("Couldn’t write " + rel + " (" + e.Message + ")", e);
                            Thread.Sleep(1000);
                        }
                    }
                    files.Add(rel);
                    w.Say(rel);
                }
            }

            w.Status = "Finishing";
            // What the previous version had and this one doesn't.
            var now = new HashSet<string>(files, StringComparer.OrdinalIgnoreCase);
            foreach (var rel in before)
                if (!now.Contains(rel) && rel != Env.Uninstaller && rel != Env.Manifest) Sys.DeleteFile(Path.Combine(dir, rel));
            Sys.RemoveEmptyDirs(dir, false);

            w.Say("Uninstall opex.exe");
            Payload.WriteProgram(Path.Combine(dir, Env.Uninstaller));
            WriteManifest(manifest, files);

            // Right after the files, so Apps & features shows the version that's really installed
            // even if a later step (shortcuts, settings) fails.
            var exe = Path.Combine(dir, Env.Exe);
            w.Say("Apps & features entry");
            var un = "\"" + Path.Combine(dir, Env.Uninstaller) + "\" /uninstall";
            Reg.Write(new Dictionary<string, object> {
                { "DisplayName", "opex" },
                { "DisplayVersion", Build.Version },
                { "Publisher", "opex" },
                { "DisplayIcon", exe + ",0" },
                { "InstallLocation", dir },
                { "UninstallString", un },
                { "QuietUninstallString", un + " /auto" },
                { "EstimatedSize", (int)Math.Min(int.MaxValue, w.Total / 1024) },
                { "NoModify", 1 },
                { "NoRepair", 1 },
                { "URLInfoAbout", "https://github.com/syhros/opex" },
            });
            Reg.RemoveOldEntries(dir);

            w.Say("Shortcuts");
            Sys.Shortcut(Path.Combine(Env.StartMenu, "opex Server.lnk"), exe, "--server", "opex Server: your library, on every screen");
            if (o.Player)
            {
                Sys.Shortcut(Path.Combine(Env.StartMenu, "opex Player.lnk"), exe, "", "opex Player");
                Sys.Shortcut(Path.Combine(Env.Desktop, "opex Player.lnk"), exe, "", "opex Player");
            }
            else
            {
                Sys.DeleteFile(Path.Combine(Env.StartMenu, "opex Player.lnk"));
                Sys.DeleteFile(Path.Combine(Env.Desktop, "opex Player.lnk"));
            }

            // The server's first start reads these and skips its own welcome window.
            if (o.SetupServer)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Env.TraySettings));
                File.WriteAllText(Env.TraySettings,
                    "{\"port\": " + o.Port + ", \"allowNetwork\": " + (o.Network ? "true" : "false")
                    + ", \"dataDir\": " + Sys.Json(o.DataDir)
                    + ", \"cacheDir\": " + (string.IsNullOrEmpty(o.CacheDir) ? "null" : Sys.Json(o.CacheDir))
                    + ", \"fromInstaller\": true}", new UTF8Encoding(false));
            }

            w.Done = w.Total;
        }

        static void WriteManifest(string path, IEnumerable<string> files)
        {
            if (File.Exists(path)) File.SetAttributes(path, FileAttributes.Normal);
            File.WriteAllLines(path, files);
            File.SetAttributes(path, FileAttributes.Hidden);
        }

        /// Start the server again (unless told not to), and the Player if Setup closed it.
        public static void Start(string dir, bool server = true)
        {
            var run = new List<string>();
            if (server) run.Add("--server");
            if (PlayerWasClosed()) run.Add("");
            try { if (File.Exists(Env.ReopenNote)) File.Delete(Env.ReopenNote); } catch { }
            if (Env.Test)
            {
                File.WriteAllLines(Path.Combine(Env.TestRoot, "started.txt"), run.Select(a => a == "" ? "(player)" : a));
                return;
            }
            foreach (var args in run)
            {
                try { Process.Start(new ProcessStartInfo(Path.Combine(dir, Env.Exe), args) { UseShellExecute = true, WorkingDirectory = dir }); } catch { }
            }
        }

        /// The Player left its note in the last quarter of an hour (an older one is from an
        /// update that never finished, and opening the Player then would be a surprise).
        static bool PlayerWasClosed()
        {
            try { return File.Exists(Env.ReopenNote) && DateTime.UtcNow - File.GetLastWriteTimeUtc(Env.ReopenNote) < TimeSpan.FromMinutes(15); }
            catch { return false; }
        }
    }

    static class Uninstaller
    {
        public static void Run(string dir, bool deleteData, int parentPid, Work w)
        {
            dir = Env.Norm(dir);
            // The copy in the install folder started us: wait for it to let go of its file.
            if (parentPid > 0) try { Process.GetProcessById(parentPid).WaitForExit(15000); } catch { }
            var dataDir = Sys.DataDir();
            w.Status = "Closing opex";
            Sys.CloseOpex(dir, w.Say);
            w.Status = "Removing files";
            var manifest = Path.Combine(dir, Env.Manifest);
            var files = File.Exists(manifest) ? File.ReadAllLines(manifest).ToList() : new List<string>();
            files.Add(Env.Uninstaller);
            files.Add(Env.Manifest);
            w.Total = files.Count;
            foreach (var rel in files)
            {
                Sys.DeleteFile(Path.Combine(dir, rel));
                w.Done++;
                w.Say(rel);
            }
            Sys.RemoveEmptyDirs(dir, true);
            foreach (var lnk in new[] { Path.Combine(Env.StartMenu, "opex Server.lnk"), Path.Combine(Env.StartMenu, "opex Player.lnk"), Path.Combine(Env.Desktop, "opex Player.lnk") })
                Sys.DeleteFile(lnk);
            Reg.Delete();
            if (deleteData)
            {
                w.Status = "Deleting your library data";
                // Only a folder that really is opex's: it has the library database.
                if (File.Exists(Path.Combine(dataDir, "opex.db")))
                {
                    w.Say("Deleting " + dataDir);
                    try { Directory.Delete(dataDir, true); } catch (Exception e) { w.Say("Couldn’t delete " + dataDir + ": " + e.Message); }
                }
                var appData = Path.Combine(Env.AppData, "opex");
                w.Say("Deleting " + appData);
                try { if (Directory.Exists(appData)) Directory.Delete(appData, true); } catch (Exception e) { w.Say("Couldn’t delete " + appData + ": " + e.Message); }
            }
            w.Done = w.Total;
        }
    }

    // ── The window ───────────────────────────────────────────────────────────────────────
    enum Page { Welcome, Location, Player, Server, Update, Installing, Done, Failed, Remove, Removing, Removed }

    sealed class SetupWindow
    {
        readonly Window win;
        readonly TextBlock title, lead, foot, askTitle, askText, windowTitle;
        readonly ContentControl body;
        readonly UniformGrid steps;
        readonly Button back, next, close, askYes, askNo;
        readonly Grid overlay;
        readonly Options o = new Options();
        readonly bool uninstall, updating;
        readonly string oldVersion, uninstallDir;
        readonly int parentPid;
        readonly long size;
        Page page;
        bool busy;
        Action askAction;
        TextBox dirBox, portBox, dataBox, cacheBox, logBox;
        CheckBox playerBox, netBox, deleteBox;
        TextBlock error, percent, amount, statusText, portEcho, spaceNote;
        ProgressBar bar;
        Work work;
        DispatcherTimer timer;

        T Find<T>(string name) where T : class { return (T)win.FindName(name); }
        static Brush B(string hex) { return (Brush)new BrushConverter().ConvertFromString(hex); }

        public SetupWindow(bool uninstall, string uninstallDir, int parentPid)
        {
            using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("opex.Window.xaml"))
                win = (Window)XamlReader.Load(s);
            title = Find<TextBlock>("PageTitle");
            lead = Find<TextBlock>("PageLead");
            foot = Find<TextBlock>("FootNote");
            body = Find<ContentControl>("Body");
            steps = Find<UniformGrid>("Steps");
            back = Find<Button>("BackBtn");
            next = Find<Button>("NextBtn");
            close = Find<Button>("CloseBtn");
            overlay = Find<Grid>("Overlay");
            askTitle = Find<TextBlock>("AskTitle");
            askText = Find<TextBlock>("AskText");
            askYes = Find<Button>("AskYes");
            askNo = Find<Button>("AskNo");
            windowTitle = Find<TextBlock>("WindowTitle");

            Find<Grid>("TitleBar").MouseLeftButtonDown += (s, e) => { if (e.ButtonState == MouseButtonState.Pressed) win.DragMove(); };
            Find<Button>("MinBtn").Click += (s, e) => win.WindowState = WindowState.Minimized;
            close.Click += (s, e) => TryClose();
            win.PreviewKeyDown += (s, e) => { if (e.Key == Key.Escape) { e.Handled = true; if (overlay.Visibility == Visibility.Visible) Hide(); else TryClose(); } };
            win.Closing += (s, e) => { if (busy) e.Cancel = true; };
            back.Click += (s, e) => Back();
            next.Click += (s, e) => Next();
            askNo.Click += (s, e) => Hide();
            askYes.Click += (s, e) => { Hide(); if (askAction != null) askAction(); };

            this.uninstall = uninstall;
            this.uninstallDir = uninstallDir;
            this.parentPid = parentPid;
            if (uninstall)
            {
                win.Title = "Uninstall opex";
                windowTitle.Text = "Uninstall";
                steps.Visibility = Visibility.Collapsed;
                Show(Page.Remove);
                return;
            }

            var existing = Reg.FindInstallDir();
            updating = existing != null && File.Exists(Path.Combine(existing, Env.Exe));
            o.Dir = updating ? existing : Env.DefaultInstallDir;
            oldVersion = Reg.Read("DisplayVersion");
            o.SetupServer = !File.Exists(Env.TraySettings) || Program.Has("/serversetup");
            o.DataDir = Env.DefaultDataDir;
            o.Player = !updating || File.Exists(Path.Combine(Env.StartMenu, "opex Player.lnk"));
            size = Payload.Size();
            if (updating)
            {
                o.SetupServer = Program.Has("/serversetup");
                steps.Visibility = Visibility.Collapsed;
                windowTitle.Text = "Update";
                Show(Page.Update);
            }
            else Show(Page.Welcome);
        }

        public void Run()
        {
            var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
            app.Run(win);
        }

        // ── Building blocks ──
        static TextBlock Text(string s, double size, string color, FontWeight weight)
        {
            return new TextBlock { Text = s, FontSize = size, Foreground = B(color), FontWeight = weight, TextWrapping = TextWrapping.Wrap };
        }
        static TextBlock Label(string s) { var t = Text(s, 13, "#C8C8CD", FontWeights.SemiBold); t.Margin = new Thickness(0, 0, 0, 6); return t; }
        static TextBlock Note(string s) { var t = Text(s, 12.5, "#9A9AA3", FontWeights.Normal); t.Margin = new Thickness(0, 6, 0, 0); return t; }
        Button Btn(string text, string style) { return new Button { Content = text, Style = (Style)win.FindResource(style) }; }

        Grid FolderRow(TextBox box, string pickTitle)
        {
            var g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var browse = Btn("Browse", "Secondary");
            browse.Margin = new Thickness(10, 0, 0, 0);
            browse.MinWidth = 96;
            browse.Click += (s, e) =>
            {
                var p = FolderPicker.Pick(win, pickTitle, box.Text);
                if (p != null) box.Text = p;
            };
            g.Children.Add(box);
            Grid.SetColumn(browse, 1);
            g.Children.Add(browse);
            return g;
        }

        CheckBox Check(string text, string note, bool on)
        {
            var sp = new StackPanel();
            sp.Children.Add(Text(text, 14, "#F4F4F5", FontWeights.SemiBold));
            if (note != null) { var n = Note(note); n.Margin = new Thickness(0, 3, 0, 0); sp.Children.Add(n); }
            return new CheckBox { Content = sp, IsChecked = on };
        }

        TextBlock Error()
        {
            error = Text("", 13, "#F2555A", FontWeights.Normal);
            error.Margin = new Thickness(0, 10, 0, 0);
            error.Visibility = Visibility.Collapsed;
            return error;
        }

        void Fail(string message)
        {
            error.Text = message;
            error.Visibility = Visibility.Visible;
        }

        void DrawSteps(int current)
        {
            steps.Children.Clear();
            var names = o.SetupServer ? new[] { "Welcome", "Location", "Player", "Server", "Install", "Done" } : new[] { "Welcome", "Location", "Player", "Install", "Done" };
            for (int i = 0; i < names.Length; i++)
            {
                var sp = new StackPanel { Margin = new Thickness(0, 0, i < names.Length - 1 ? 6 : 0, 0) };
                sp.Children.Add(new Border { Height = 3, CornerRadius = new CornerRadius(1.5), Background = B(i <= current ? "#2EC4B6" : "#232327") });
                var t = Text(names[i], 12, i == current ? "#F4F4F5" : "#6A6A73", i == current ? FontWeights.SemiBold : FontWeights.Normal);
                t.Margin = new Thickness(0, 7, 0, 0);
                sp.Children.Add(t);
                steps.Children.Add(sp);
            }
        }

        int StepOf(Page p)
        {
            switch (p)
            {
                case Page.Welcome: return 0;
                case Page.Location: return 1;
                case Page.Player: return 2;
                case Page.Server: return 3;
                case Page.Installing: case Page.Failed: return o.SetupServer ? 4 : 3;
                case Page.Done: return o.SetupServer ? 5 : 4;
                default: return 0;
            }
        }

        void SpaceNote()
        {
            if (spaceNote == null) return;
            string text = "Needs about " + Env.Gb(size);
            try
            {
                var root = Path.GetPathRoot(Env.Norm(dirBox != null ? dirBox.Text : o.Dir));
                var d = new DriveInfo(root);
                text += " · " + Env.Gb(d.AvailableFreeSpace) + " free on " + root.TrimEnd('\\');
            }
            catch { }
            spaceNote.Text = text;
        }

        // ── Pages ──
        void Show(Page p)
        {
            page = p;
            error = null;
            back.Visibility = Visibility.Visible;
            back.Content = "Back";
            next.Style = (Style)win.FindResource("Primary");
            next.IsEnabled = true;
            next.Content = "Next";
            foot.Text = "opex " + Build.Version;
            if (steps.Visibility == Visibility.Visible) DrawSteps(StepOf(p));
            var sp = new StackPanel();
            body.Content = sp;
            switch (p)
            {
                case Page.Welcome:
                    title.Text = "Welcome to opex";
                    lead.Text = "Your films and TV, on every screen. This sets up opex Server, which keeps your library available to your browser, phone and TV, and, if you like, the opex Player for this PC.";
                    sp.Children.Add(Text("It takes about a minute. You can change everything later.", 14, "#C8C8CD", FontWeights.Normal));
                    back.Visibility = Visibility.Hidden;
                    next.Content = "Get started";
                    break;

                case Page.Location:
                    title.Text = "Where should opex go?";
                    lead.Text = "opex installs just for you, so it doesn’t need administrator rights.";
                    sp.Children.Add(Label("Install folder"));
                    dirBox = new TextBox { Text = o.Dir };
                    dirBox.TextChanged += (s, e) => SpaceNote();
                    sp.Children.Add(FolderRow(dirBox, "Where to install opex"));
                    sp.Children.Add(Note("opex keeps its program files here. Your library data has its own folder, chosen in a moment."));
                    sp.Children.Add(Error());
                    spaceNote = foot;
                    SpaceNote();
                    break;

                case Page.Player:
                    title.Text = "Watch on this PC too?";
                    lead.Text = "opex Server runs in the tray and starts with Windows. The opex Player plays your library here, full screen, with mpv.";
                    playerBox = Check("Install the opex Player", "Smooth 4K and HDR, every audio track and subtitle format, and a shortcut on your desktop.", o.Player);
                    sp.Children.Add(playerBox);
                    if (!o.SetupServer) next.Content = "Install";
                    break;

                case Page.Server:
                    title.Text = "Set up opex Server";
                    lead.Text = "Change any of this later: right-click the opex icon in the tray and choose Settings.";
                    var top = new Grid();
                    top.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(130) });
                    top.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    var portCol = new StackPanel();
                    portCol.Children.Add(Label("Port"));
                    portBox = new TextBox { Text = o.Port.ToString(), MaxLength = 5 };
                    portCol.Children.Add(portBox);
                    top.Children.Add(portCol);
                    var right = new StackPanel { Margin = new Thickness(18, 0, 0, 0), VerticalAlignment = VerticalAlignment.Bottom };
                    portEcho = Note("");
                    portEcho.Margin = new Thickness(0, 0, 0, 8);
                    right.Children.Add(portEcho);
                    netBox = Check("Let phones, TVs and other computers on my home network connect", null, o.Network);
                    right.Children.Add(netBox);
                    Grid.SetColumn(right, 1);
                    top.Children.Add(right);
                    portBox.TextChanged += (s, e) => portEcho.Text = "opex opens at http://localhost:" + (portBox.Text.Trim() == "" ? "…" : portBox.Text.Trim());
                    portEcho.Text = "opex opens at http://localhost:" + o.Port;
                    sp.Children.Add(top);
                    var dl = Label("Library data: the database, artwork and thumbnails");
                    dl.Margin = new Thickness(0, 10, 0, 6);
                    sp.Children.Add(dl);
                    dataBox = new TextBox { Text = o.DataDir };
                    sp.Children.Add(FolderRow(dataBox, "Where opex keeps its library data"));
                    var cl = Label("Cache: timeline thumbnails and transcodes (optional)");
                    cl.Margin = new Thickness(0, 10, 0, 6);
                    sp.Children.Add(cl);
                    cacheBox = new TextBox { Text = o.CacheDir };
                    sp.Children.Add(FolderRow(cacheBox, "Where opex keeps its cache"));
                    // Scans, thumbnails and transcodes read the media while writing here: one drive doing both is slow.
                    var tip = Note("Tip: a different drive from your media (an SSD is best) keeps scans, thumbnails and playback quick.");
                    tip.Margin = new Thickness(0, 8, 0, 0);
                    sp.Children.Add(tip);
                    sp.Children.Add(Error());
                    next.Content = "Install";
                    break;

                case Page.Update:
                    title.Text = "Update opex";
                    lead.Text = (oldVersion != null && oldVersion != Build.Version ? "opex " + oldVersion + " is installed. This updates it to " + Build.Version + "." : "opex is already installed. This brings it up to date (" + Build.Version + ").")
                        + " Your library and settings stay as they are.";
                    var where = Text(o.Dir, 13, "#C8C8CD", FontWeights.Normal);
                    where.FontFamily = new FontFamily("Cascadia Mono, Consolas");
                    sp.Children.Add(Label("Installed in"));
                    sp.Children.Add(where);
                    playerBox = Check("Keep the opex Player", "The desktop player for this PC.", o.Player);
                    playerBox.Margin = new Thickness(0, 20, 0, 0);
                    sp.Children.Add(playerBox);
                    back.Visibility = Visibility.Hidden;
                    next.Content = "Update";
                    spaceNote = foot;
                    SpaceNote();
                    break;

                case Page.Installing:
                case Page.Removing:
                    title.Text = p == Page.Installing ? (updating ? "Updating opex" : "Installing opex") : "Removing opex";
                    lead.Text = p == Page.Installing ? "Copying opex Server, the web app, ffmpeg and the Player onto this PC." : "Removing opex from this PC.";
                    var row = new Grid();
                    percent = Text("0%", 30, "#F4F4F5", FontWeights.Bold);
                    percent.FontFamily = new FontFamily("Segoe UI Variable Display, Segoe UI");
                    row.Children.Add(percent);
                    var info = new StackPanel { HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom };
                    statusText = Text("Starting", 13, "#C8C8CD", FontWeights.SemiBold);
                    statusText.TextAlignment = TextAlignment.Right;
                    amount = Text("", 12.5, "#9A9AA3", FontWeights.Normal);
                    amount.TextAlignment = TextAlignment.Right;
                    info.Children.Add(statusText);
                    info.Children.Add(amount);
                    row.Children.Add(info);
                    sp.Children.Add(row);
                    bar = new ProgressBar { Minimum = 0, Maximum = 1000, Margin = new Thickness(0, 10, 0, 14) };
                    sp.Children.Add(bar);
                    logBox = new TextBox
                    {
                        IsReadOnly = true, Height = 108, Padding = new Thickness(10, 6, 4, 6), FontSize = 11.5,
                        FontFamily = new FontFamily("Cascadia Mono, Consolas"), Foreground = B("#9A9AA3"),
                        VerticalContentAlignment = VerticalAlignment.Top, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                        TextWrapping = TextWrapping.NoWrap, HorizontalScrollBarVisibility = ScrollBarVisibility.Hidden,
                    };
                    sp.Children.Add(logBox);
                    back.Visibility = Visibility.Hidden;
                    next.IsEnabled = false;
                    next.Content = p == Page.Installing ? "Installing…" : "Removing…";
                    break;

                case Page.Done:
                    title.Text = updating ? "opex is up to date" : "opex is ready";
                    lead.Text = o.SetupServer
                        ? "opex Server is starting in your tray. In a moment it opens in your browser to add your films and TV."
                        : "opex Server is starting in your tray, with your settings as they were.";
                    if (o.Player) sp.Children.Add(Text("The opex Player is on your desktop and in the Start menu.", 14, "#C8C8CD", FontWeights.Normal));
                    var hint = Note(o.SetupServer
                        ? "Open opex any time from the tray icon, or at http://localhost:" + o.Port + " on this PC."
                        : "Open opex any time from the tray icon by the clock.");
                    hint.Margin = new Thickness(0, 12, 0, 0);
                    sp.Children.Add(hint);
                    back.Visibility = Visibility.Hidden;
                    next.Content = "Finish";
                    break;

                case Page.Failed:
                    title.Text = updating ? "opex couldn’t be updated" : "opex couldn’t be installed";
                    lead.Text = "Nothing you had is lost: your library and settings are untouched.";
                    sp.Children.Add(Text(work != null ? work.Status : "", 13, "#9A9AA3", FontWeights.Normal));
                    var msg = Text(lastError ?? "", 14, "#F2555A", FontWeights.Normal);
                    msg.Margin = new Thickness(0, 6, 0, 0);
                    sp.Children.Add(msg);
                    back.Content = "Close";
                    next.Content = "Try again";
                    break;

                case Page.Remove:
                    var data = Sys.DataDir();
                    title.Text = "Remove opex?";
                    lead.Text = "This removes opex Server and the opex Player from this PC.";
                    var w2 = Text(uninstallDir, 13, "#C8C8CD", FontWeights.Normal);
                    w2.FontFamily = new FontFamily("Cascadia Mono, Consolas");
                    sp.Children.Add(Label("Installed in"));
                    sp.Children.Add(w2);
                    deleteBox = Check("Also delete my library data", "The database, artwork, thumbnails and settings in " + data + ". Leave this unticked to keep your library for a later install.", false);
                    deleteBox.Margin = new Thickness(0, 20, 0, 0);
                    sp.Children.Add(deleteBox);
                    back.Content = "Cancel";
                    next.Content = "Remove";
                    next.Style = (Style)win.FindResource("Danger");
                    break;

                case Page.Removed:
                    title.Text = "opex is removed";
                    lead.Text = deleteBox != null && deleteBox.IsChecked == true
                        ? "opex and your library data are gone from this PC."
                        : "Your library data is still there if you install opex again.";
                    back.Visibility = Visibility.Hidden;
                    next.Content = "Close";
                    next.Style = (Style)win.FindResource("Primary");
                    break;
            }
            next.Focus();
        }

        string lastError;

        void Back()
        {
            switch (page)
            {
                case Page.Location: Show(Page.Welcome); break;
                case Page.Player: Show(Page.Location); break;
                case Page.Server: Show(Page.Player); break;
                case Page.Failed: win.Close(); break;
                case Page.Remove: win.Close(); break;
            }
        }

        void Next()
        {
            switch (page)
            {
                case Page.Welcome: Show(Page.Location); break;
                case Page.Location:
                    var d = dirBox.Text.Trim().TrimEnd('\\');
                    if (d.Length < 3 || d[1] != ':' || d[2] != '\\') { Fail("Choose a full folder path, such as D:\\Apps\\opex."); return; }
                    if (!string.Equals(Path.GetFileName(d), "opex", StringComparison.OrdinalIgnoreCase)) d = Path.Combine(d, "opex");
                    var problem = Sys.ProblemWithInstallDir(d);
                    if (problem != null) { Fail(problem); return; }
                    o.Dir = d;
                    Show(Page.Player);
                    break;
                case Page.Player:
                    o.Player = playerBox.IsChecked == true;
                    if (o.SetupServer) Show(Page.Server); else BeginInstall();
                    break;
                case Page.Server:
                    int port;
                    if (!int.TryParse(portBox.Text.Trim(), out port) || port < 1024 || port > 65535) { Fail("Choose a port between 1024 and 65535."); return; }
                    var data = dataBox.Text.Trim();
                    if (data.Length < 3 || data[1] != ':' || data[2] != '\\') { Fail("Choose a full folder path for the library data, such as D:\\opex."); return; }
                    if (Env.Same(data, o.Dir) || Env.Norm(data).StartsWith(Env.Norm(o.Dir) + "\\", StringComparison.OrdinalIgnoreCase))
                    { Fail("Keep the library data out of the program folder (" + o.Dir + "), so updates and uninstalling never touch it."); return; }
                    var cache = cacheBox.Text.Trim();
                    if (cache != "" && (cache.Length < 3 || cache[1] != ':' || cache[2] != '\\')) { Fail("Choose a full folder path for the cache, or leave it empty."); return; }
                    o.Port = port;
                    o.DataDir = data;
                    o.CacheDir = cache;
                    o.Network = netBox.IsChecked == true;
                    BeginInstall();
                    break;
                case Page.Update:
                    o.Player = playerBox.IsChecked == true;
                    BeginInstall();
                    break;
                case Page.Failed: BeginInstall(); break;
                case Page.Done:
                case Page.Removed:
                    win.Close();
                    break;
                case Page.Remove:
                    BeginUninstall(deleteBox.IsChecked == true);
                    break;
            }
        }

        void Ask(string heading, string text, string yes, string no, Action onYes)
        {
            askTitle.Text = heading;
            askText.Text = text;
            askYes.Content = yes;
            askNo.Content = no;
            askAction = onYes;
            overlay.Visibility = Visibility.Visible;
            askYes.Focus();
        }

        void Hide() { overlay.Visibility = Visibility.Collapsed; next.Focus(); }

        void TryClose()
        {
            if (busy) return;
            if (page == Page.Done || page == Page.Removed || page == Page.Failed || page == Page.Remove) { win.Close(); return; }
            Ask(updating ? "Stop the update?" : "Stop setting up opex?", "Nothing has been changed yet.", "Stop", "Keep going", () => win.Close());
        }

        void BeginInstall()
        {
            int running = Sys.RunningFrom(o.Dir).Count;
            if (running > 0)
            {
                Ask("opex is running", "Setup closes it first: the server stops cleanly, and starts again when setup is done. Anything playing stops.", "Close opex and continue", "Cancel", () => RunWork(Page.Installing, w => Installer.Run(o, w), () => { Installer.Start(o.Dir); Show(Page.Done); }));
                return;
            }
            RunWork(Page.Installing, w => Installer.Run(o, w), () => { Installer.Start(o.Dir); Show(Page.Done); });
        }

        void BeginUninstall(bool deleteData)
        {
            RunWork(Page.Removing, w => Uninstaller.Run(uninstallDir, deleteData, parentPid, w), () => Show(Page.Removed));
        }

        void RunWork(Page progressPage, Action<Work> job, Action done)
        {
            work = new Work();
            busy = true;
            close.IsEnabled = false;
            Show(progressPage);
            var w = work;
            Exception failure = null;
            var t = new Thread(() => { try { job(w); } catch (Exception e) { failure = e; } });
            t.SetApartmentState(ApartmentState.STA);
            t.IsBackground = true;
            timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(80) };
            int lines = 0;
            timer.Tick += (s, e) =>
            {
                double frac = w.Total > 0 ? Math.Min(1, w.Done / (double)w.Total) : 0;
                bar.Value = frac * 1000;
                percent.Text = ((int)Math.Floor(frac * 100)) + "%";
                statusText.Text = w.Status;
                amount.Text = progressPage == Page.Installing && w.Total > 0 ? Env.Gb(w.Done) + " of " + Env.Gb(w.Total) : (w.Total > 0 ? w.Done + " of " + w.Total + " files" : "");
                var sb = new StringBuilder();
                string line;
                while (w.Log.TryDequeue(out line)) { sb.Append(line).Append('\n'); lines++; }
                if (sb.Length > 0)
                {
                    if (lines > 800) { logBox.Text = logBox.Text.Substring(Math.Max(0, logBox.Text.Length - 20000)); lines = 400; }
                    logBox.AppendText(sb.ToString());
                    logBox.ScrollToEnd();
                }
                if (!t.IsAlive)
                {
                    timer.Stop();
                    busy = false;
                    close.IsEnabled = true;
                    if (failure != null)
                    {
                        lastError = failure.Message;
                        if (progressPage == Page.Installing) Show(Page.Failed);
                        else
                        {
                            statusText.Text = "Couldn’t finish";
                            amount.Text = failure.Message;
                            next.IsEnabled = true;
                            next.Content = "Close";
                            page = Page.Removed;
                        }
                    }
                    else done();
                }
            };
            t.Start();
            timer.Start();
        }
    }

    static class Program
    {
        static string[] argv = new string[0];
        public static bool Has(string flag) { return argv.Any(a => string.Equals(a, flag, StringComparison.OrdinalIgnoreCase)); }
        static string Value(string flag)
        {
            var a = argv.FirstOrDefault(x => x.StartsWith(flag + ":", StringComparison.OrdinalIgnoreCase));
            return a == null ? null : a.Substring(flag.Length + 1).Trim('"');
        }

        [STAThread]
        static int Main(string[] args)
        {
            argv = args;
            Env.TestRoot = Value("/test-root");
            bool auto = Has("/auto");
            // "Uninstall opex.exe" opened by hand (double-clicked in the install folder) uninstalls,
            // with its window to confirm. Only Apps & features passes /uninstall.
            bool openedAsUninstaller = !auto && Value("/uninstall-run") == null
                && string.Equals(Path.GetFileName(Assembly.GetExecutingAssembly().Location), Env.Uninstaller, StringComparison.OrdinalIgnoreCase);
            try
            {
                if (Has("/uninstall") || openedAsUninstaller)
                {
                    // This copy lives in the install folder and can't delete itself: run a copy from %TEMP%.
                    var dir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                    var tmp = Path.Combine(Path.GetTempPath(), "opex-uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
                    File.Copy(Assembly.GetExecutingAssembly().Location, tmp);
                    var pass = "/uninstall-run:\"" + dir + "\" /parent:" + Process.GetCurrentProcess().Id
                        + (Env.Test ? " \"/test-root:" + Env.TestRoot + "\"" : "") + (auto ? " /auto" : "") + (Has("/delete-data") ? " /delete-data" : "");
                    Process.Start(new ProcessStartInfo(tmp, pass) { UseShellExecute = false });
                    return 0;
                }
                var target = Value("/uninstall-run");
                if (target != null)
                {
                    int parent;
                    int.TryParse(Value("/parent") ?? "0", out parent);
                    try
                    {
                        if (auto) { Uninstaller.Run(target, Has("/delete-data"), parent, new Work()); return 0; }
                        new SetupWindow(true, target, parent).Run();
                        return 0;
                    }
                    finally { DeleteSelfLater(); }
                }
                if (auto)
                {
                    Log("opex " + Build.Version + " silent install started (" + string.Join(" ", args) + ")", true);
                    var existing = Reg.FindInstallDir();
                    var updating = existing != null && File.Exists(Path.Combine(existing, Env.Exe));
                    var o = new Options
                    {
                        Dir = Value("/dir") ?? existing ?? Env.DefaultInstallDir,
                        // An update keeps the Player if it's installed (and doesn't add it if it isn't).
                        Player = Value("/player") != null ? Value("/player") != "0" : !updating || File.Exists(Path.Combine(Env.StartMenu, "opex Player.lnk")),
                        SetupServer = !File.Exists(Env.TraySettings) || Has("/serversetup"),
                        DataDir = Env.DefaultDataDir,
                    };
                    Installer.Run(o, new Work());
                    Log("Installed in " + o.Dir);
                    Installer.Start(o.Dir, !Has("/noserver"));
                    Log("Done");
                    return 0;
                }
                new SetupWindow(false, null, 0).Run();
                return 0;
            }
            catch (Exception e)
            {
                if (Env.Test) File.WriteAllText(Path.Combine(Env.TestRoot, "setup-error.txt"), e.ToString());
                if (auto) Log("Failed: " + e);
                if (!auto) MessageBox.Show(e.Message, "opex Setup", MessageBoxButton.OK, MessageBoxImage.Error);
                return 1;
            }
        }

        static void Log(string line, bool fresh = false)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Env.SetupLog));
                var text = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line + Environment.NewLine;
                if (fresh) File.WriteAllText(Env.SetupLog, text);
                else File.AppendAllText(Env.SetupLog, text);
            }
            catch { }
        }

        /// The %TEMP% copy of the uninstaller removes itself once it has exited.
        static void DeleteSelfLater()
        {
            var self = Assembly.GetExecutingAssembly().Location;
            if (!Path.GetFileName(self).StartsWith("opex-uninstall-", StringComparison.OrdinalIgnoreCase)) return;
            try
            {
                Process.Start(new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & del /f /q \"" + self + "\"")
                { UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden });
            }
            catch { }
        }
    }
}
