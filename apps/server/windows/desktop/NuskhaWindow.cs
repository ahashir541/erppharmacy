// Nuskha (and Nuskha HQ) as a Windows program: its own window, icon, taskbar button and title bar
// around the Nuskha server on this PC, drawn by Microsoft Edge WebView2 (part of Windows 10/11).
// No browser around it: no address bar, no browser right-click menu, no developer tools, no
// browser shortcuts. Links to WhatsApp, email and other websites open outside, in their own apps.
// Built by build.mjs / build-hq.mjs with the C# compiler that comes with Windows (.NET Framework);
// compiled with /define:HQ it becomes Nuskha HQ.exe. If WebView2 is missing it opens an Edge window.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
#if HQ
    public const string Title = "Nuskha HQ";
    const string Profile = "NuskhaHQ";
#else
    public const string Title = "Nuskha";
    const string Profile = "Nuskha";
#endif

    [DllImport("user32.dll")] static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [STAThread]
    static void Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string url = Arg(args, "--url");
#if HQ
        if (url == null) url = "http://localhost:" + Port(Path.Combine(dir, "hq.json"), 5299) + "/";
#else
        if (url == null) url = "http://localhost:" + Port(Path.Combine(dir, "config.json"), 5199) + "/";
#endif
        // One window: opening Nuskha again brings the open one to the front.
        bool first;
        Mutex one = new Mutex(true, "Local\\NuskhaWindow-" + Profile, out first);
        if (!first)
        {
            IntPtr h = FindWindow(null, Title);
            if (h != IntPtr.Zero) { if (IsIconic(h)) ShowWindow(h, 9); SetForegroundWindow(h); }
            return;
        }
        string version = null;
        try { version = CoreWebView2Environment.GetAvailableBrowserVersionString(); } catch { }
        if (string.IsNullOrEmpty(version))
        {
            // No WebView2 on this PC (very old Windows): an Edge app window instead.
            try { Process.Start(new ProcessStartInfo("msedge.exe", "--app=" + url) { UseShellExecute = true }); } catch { }
            return;
        }
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } // sharp text on every screen scale
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainWindow(url, Profile));
        GC.KeepAlive(one);
    }

    static string Arg(string[] args, string name)
    {
        for (int i = 0; i < args.Length - 1; i++) if (args[i] == name) return args[i + 1];
        return null;
    }

    static int Port(string file, int fallback)
    {
        try
        {
            Match m = Regex.Match(File.ReadAllText(file), "\"(?:port|local_port)\"\\s*:\\s*(\\d+)");
            if (m.Success) return int.Parse(m.Groups[1].Value);
        }
        catch { }
        return fallback;
    }
}

class MainWindow : Form
{
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
    const int Edge = 6;          // px around the page where the window can be resized
    const int BarHeight = 34;    // Nuskha's own title strip
    readonly Panel nativeBar = new Panel();

    static readonly Color Page = Color.FromArgb(0xF4, 0xF6, 0xF8);
    static readonly Color Navy = Color.FromArgb(0x1A, 0x14, 0x46);
    readonly string url;
    readonly string origin;
    readonly string profile;
    readonly WebView2 web = new WebView2();
    readonly Label waiting = new Label();
    int tries;

    public MainWindow(string url, string profile)
    {
        this.url = url;
        this.profile = profile;
        Uri u = new Uri(url);
        origin = u.Scheme + "://" + u.Authority;
        Text = Program.Title;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        BackColor = Color.FromArgb(0xD9, 0xDC, 0xE6); // the thin frame you see when the window is not full screen
        // Professional software look: no Windows title bar; Nuskha draws its own strip (title, − □ ×).
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1366, 820);
        MinimumSize = new Size(1000, 640);
        WindowState = FormWindowState.Maximized;
        waiting.Dock = DockStyle.Fill;
        waiting.TextAlign = ContentAlignment.MiddleCenter;
        waiting.Font = new Font("Segoe UI", 15f);
        waiting.ForeColor = Navy;
        waiting.BackColor = Color.White;
        waiting.Text = ""; // the opening animation in the page takes over; no words while it starts
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = Color.White;
        // While the page is not there yet, a plain native strip with the title and − ×, so the window can always be closed.
        nativeBar.Dock = DockStyle.Top;
        nativeBar.Height = BarHeight;
        nativeBar.BackColor = Color.White;
        Label t = new Label { Text = Program.Title, AutoSize = false, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft,
                              Padding = new Padding(14, 0, 0, 0), Font = new Font("Segoe UI Semibold", 10f), ForeColor = Navy };
        t.MouseDown += (o, e) => { if (e.Button == MouseButtons.Left) { ReleaseCapture(); SendMessage(Handle, 0xA1, (IntPtr)2, IntPtr.Zero); } };
        Button close = BarButton("✕", () => Close());
        Button min = BarButton("—", () => WindowState = FormWindowState.Minimized);
        nativeBar.Controls.Add(close);
        nativeBar.Controls.Add(min);
        nativeBar.Controls.Add(t);
        t.BringToFront(); // the title fills what the buttons leave (Fill is laid out last)
        Controls.Add(web);
        Controls.Add(waiting);
        Controls.Add(nativeBar);
        waiting.BringToFront();
        nativeBar.BringToFront();
        waiting.VisibleChanged += (o, e) => nativeBar.Visible = waiting.Visible;
        Load += async (s, e) => await Start();
    }

    Button BarButton(string text, Action click)
    {
        Button b = new Button { Text = text, Dock = DockStyle.Right, Width = 46, FlatStyle = FlatStyle.Flat, BackColor = Color.White,
                                ForeColor = Navy, Font = new Font("Segoe UI", 10f), TabStop = false };
        b.FlatAppearance.BorderSize = 0;
        b.Click += (o, e) => click();
        return b;
    }

    // Full screen without covering the taskbar; a thin frame for resizing when not full screen.
    void FitFrame()
    {
        try { MaximizedBounds = new Rectangle(Point.Empty, Screen.FromHandle(Handle).WorkingArea.Size); } catch { }
        Padding = WindowState == FormWindowState.Maximized ? Padding.Empty : new Padding(1);
    }

    protected override void OnResize(EventArgs e)
    {
        FitFrame();
        base.OnResize(e);
        try { if (web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsString(WindowState == FormWindowState.Maximized ? "maximized" : "normal"); } catch { }
    }

    protected override void OnLocationChanged(EventArgs e) { FitFrame(); base.OnLocationChanged(e); }

    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams cp = base.CreateParams;
            cp.Style |= 0x00020000 | 0x00040000; // minimize box + resizable frame behaviour (snap, Win+arrows) without a title bar
            return cp;
        }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0083 && m.WParam != IntPtr.Zero) { m.Result = IntPtr.Zero; return; } // WM_NCCALCSIZE: no Windows frame drawn
        base.WndProc(ref m);
        if (m.Msg == 0x0084 && WindowState != FormWindowState.Maximized) // WM_NCHITTEST: resize from the edges
        {
            Point p = PointToClient(new Point(unchecked((short)(long)m.LParam), unchecked((short)((long)m.LParam >> 16))));
            bool l = p.X < Edge, r = p.X >= ClientSize.Width - Edge, t = p.Y < Edge, b = p.Y >= ClientSize.Height - Edge;
            if (t && l) m.Result = (IntPtr)13; else if (t && r) m.Result = (IntPtr)14; else if (b && l) m.Result = (IntPtr)16;
            else if (b && r) m.Result = (IntPtr)17; else if (l) m.Result = (IntPtr)10; else if (r) m.Result = (IntPtr)11;
            else if (t) m.Result = (IntPtr)12; else if (b) m.Result = (IntPtr)15;
        }
    }

    void FromPage(string msg)
    {
        if (msg == "min") WindowState = FormWindowState.Minimized;
        else if (msg == "max") WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
        else if (msg == "close") Close();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int round = 2; // Windows 11: rounded window corners
        try { DwmSetWindowAttribute(Handle, 33, ref round, 4); } catch { }
        // Windows 11: a light title bar in Nuskha's colours instead of a black one.
        int light = 0, caption = Bgr(Page), text = Bgr(Navy);
        try
        {
            DwmSetWindowAttribute(Handle, 20, ref light, 4);   // not dark mode
            DwmSetWindowAttribute(Handle, 35, ref caption, 4); // caption colour
            DwmSetWindowAttribute(Handle, 34, ref caption, 4); // border colour
            DwmSetWindowAttribute(Handle, 36, ref text, 4);    // title text colour
        }
        catch { }
    }

    static int Bgr(Color c) { return c.R | (c.G << 8) | (c.B << 16); }

    async Task Start()
    {
        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nuskha", "Window-" + profile);
        CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, data, new CoreWebView2EnvironmentOptions());
        await web.EnsureCoreWebView2Async(env);
        CoreWebView2 core = web.CoreWebView2;
        CoreWebView2Settings s = core.Settings;
        s.AreDevToolsEnabled = false;
        s.AreBrowserAcceleratorKeysEnabled = false; // no Find, Print page, Reload, View source …
        s.IsStatusBarEnabled = false;
        s.IsSwipeNavigationEnabled = false;
        s.IsGeneralAutofillEnabled = false;
        s.IsPasswordAutosaveEnabled = false;
        s.IsBuiltInErrorPageEnabled = false;
        s.IsZoomControlEnabled = true; // Ctrl + mouse wheel still makes text bigger for older eyes
        s.IsNonClientRegionSupportEnabled = true; // the page's title strip moves the window (CSS app-region: drag)
        core.WebMessageReceived += (o, a) => { try { FromPage(a.TryGetWebMessageAsString()); } catch { } };
        await core.AddScriptToExecuteOnDocumentCreatedAsync(TitleStrip.Script(origin, Program.Title));

        core.ContextMenuRequested += (o, a) =>
        {
            // Only boxes you type in get a menu, and only cut / copy / paste / select all / undo.
            if (!a.ContextMenuTarget.IsEditable) { a.Handled = true; return; }
            string[] keep = { "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "undo", "redo", "emoji" };
            for (int i = a.MenuItems.Count - 1; i >= 0; i--)
            {
                CoreWebView2ContextMenuItem item = a.MenuItems[i];
                if (item.Kind == CoreWebView2ContextMenuItemKind.Separator) continue;
                if (Array.IndexOf(keep, item.Name) < 0) a.MenuItems.RemoveAt(i);
            }
            for (int i = a.MenuItems.Count - 1; i >= 0; i--)
            {
                bool sep = a.MenuItems[i].Kind == CoreWebView2ContextMenuItemKind.Separator;
                bool edge = i == 0 || i == a.MenuItems.Count - 1 || a.MenuItems[i - 1].Kind == CoreWebView2ContextMenuItemKind.Separator;
                if (sep && edge) a.MenuItems.RemoveAt(i);
            }
        };
        core.NewWindowRequested += (o, a) =>
        {
            // "Sign in with Google" opens Google in a small window that reports back to Nuskha: it must
            // stay inside the program (a WebView2 popup keeps window.opener). Everything else opens outside.
            if (SignIn(a.Uri)) return;
            a.Handled = true;
            Outside(a.Uri);
        };
        core.NavigationStarting += (o, a) =>
        {
            if (!Ours(a.Uri) && !SignIn(a.Uri)) { a.Cancel = true; Outside(a.Uri); }
        };
        core.NavigationCompleted += (o, a) =>
        {
            if (a.IsSuccess) { tries = 0; waiting.Visible = false; }
            else if (a.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) Retry();
        };
        core.Navigate(url);
    }

    bool Ours(string uri)
    {
        return uri.StartsWith(origin + "/", StringComparison.OrdinalIgnoreCase) || uri == origin || uri.StartsWith("about:") || uri.StartsWith("data:") || uri.StartsWith("blob:");
    }

    /** Google sign-in pages (accounts.google.com and the pages it passes through). */
    static bool SignIn(string uri)
    {
        Uri u;
        if (!Uri.TryCreate(uri, UriKind.Absolute, out u) || u.Scheme != "https") return false;
        string h = u.Host.ToLowerInvariant();
        return h == "accounts.google.com" || h.EndsWith(".accounts.google.com") || h == "accounts.youtube.com"
            || h == "myaccount.google.com" || h == "ssl.gstatic.com" || h == "www.gstatic.com";
    }

    static void Outside(string uri)
    {
        // WhatsApp, email, phone and websites open in their own app or the PC's browser.
        if (string.IsNullOrEmpty(uri)) return;
        string l = uri.ToLowerInvariant();
        if (!(l.StartsWith("https://") || l.StartsWith("http://") || l.StartsWith("whatsapp:") || l.StartsWith("mailto:") || l.StartsWith("tel:"))) return;
        try { Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true }); } catch { }
    }

    void Retry()
    {
        // Nuskha's server may still be starting (just after the PC was switched on).
        tries++;
        // A quiet white screen first (it usually opens within seconds); words only when it takes long.
        waiting.Text = tries <= 3 ? "" : tries < 60 ? "Still opening… the shop computer may be starting up."
                     : Program.Title + " is not running on this PC. Restart the PC, or ask for help.";
        waiting.Visible = true;
        waiting.BringToFront();
        if (tries >= 90) return;
        System.Windows.Forms.Timer t = new System.Windows.Forms.Timer { Interval = 2000 };
        t.Tick += (o, e) => { t.Stop(); t.Dispose(); if (web.CoreWebView2 != null) web.CoreWebView2.Navigate(url); };
        t.Start();
    }
}

/** Nuskha's own title strip, put into every page of this window (never in a browser or on the cloud). */
static class TitleStrip
{
    public static string Script(string origin, string title)
    {
        return @"(function(){
if (window.top !== window || location.origin !== '" + origin + @"') return;
function add(){
 if (document.getElementById('nk-titlebar')) return;
 var de = document.documentElement; de.classList.add('nk-framed');
 var st = document.createElement('style');
 st.textContent = '" + Css + @"';
 (document.head || de).appendChild(st);
 var bar = document.createElement('div'); bar.id = 'nk-titlebar'; bar.setAttribute('role','banner');
 bar.innerHTML = '" + Html.Replace("TITLE", title) + @"';
 document.body.appendChild(bar);
 function post(m){ try { window.chrome.webview.postMessage(m); } catch(e){} }
 bar.querySelector('[data-a=min]').onclick = function(){ post('min'); };
 bar.querySelector('[data-a=max]').onclick = function(){ post('max'); };
 bar.querySelector('[data-a=close]').onclick = function(){ post('close'); };
 try { window.chrome.webview.addEventListener('message', function(e){ de.classList.toggle('nk-max', e.data === 'maximized'); }); } catch(e){}
 de.classList.add('nk-max');
}
if (document.body) add(); else document.addEventListener('DOMContentLoaded', add);
})();";
    }

    const string Css =
        "html.nk-framed body{padding-top:34px!important;box-sizing:border-box!important}" +
        "html.nk-framed .office{height:100%!important}" +
        "html.nk-framed .owner-view-gate{min-height:calc(100vh - 34px)!important}" +
        "#nk-titlebar{position:fixed;top:0;left:0;right:0;height:34px;z-index:2147483000;display:flex;align-items:center;background:#fff;" +
        "border-bottom:1px solid #eceef4;font:600 13px Inter,Segoe UI,system-ui,sans-serif;color:#1a1446;app-region:drag;-webkit-app-region:drag;user-select:none}" +
        "#nk-titlebar .nk-t{display:flex;align-items:center;gap:8px;padding-left:12px;flex:1;min-width:0}" +
        "#nk-titlebar .nk-t svg{width:18px;height:18px}" +
        "#nk-titlebar button{app-region:no-drag;-webkit-app-region:no-drag;width:46px;height:34px;border:0;background:transparent;color:#45556a;" +
        "display:inline-flex;align-items:center;justify-content:center;cursor:default;transition:background .12s}" +
        "#nk-titlebar button:hover{background:#f1f2f7;color:#1a1446}" +
        "#nk-titlebar button.nk-x:hover{background:#c42b1c;color:#fff}" +
        "#nk-titlebar .nk-r{display:none}html.nk-max #nk-titlebar .nk-r{display:block}html.nk-max #nk-titlebar .nk-m{display:none}" +
        "@media print{#nk-titlebar{display:none}html.nk-framed body{padding-top:0!important}}";

    const string Html =
        "<div class=\"nk-t\"><svg viewBox=\"0 0 64 64\" aria-hidden=\"true\"><circle cx=\"32\" cy=\"32\" r=\"32\" fill=\"#1a1446\"/>" +
        "<path d=\"M15 28C15 44 22 50 32 50C42 50 49 44 49 28\" fill=\"none\" stroke=\"#fff\" stroke-width=\"7\" stroke-linecap=\"round\"/>" +
        "<circle cx=\"32\" cy=\"22\" r=\"5.5\" fill=\"#f5a623\"/></svg><span>TITLE</span></div>" +
        "<button type=\"button\" data-a=\"min\" title=\"Minimize\" aria-label=\"Minimize\"><svg width=\"10\" height=\"10\" viewBox=\"0 0 10 10\"><path d=\"M0 5h10\" stroke=\"currentColor\"/></svg></button>" +
        "<button type=\"button\" data-a=\"max\" title=\"Maximize\" aria-label=\"Maximize or restore\"><svg class=\"nk-m\" width=\"10\" height=\"10\" viewBox=\"0 0 10 10\"><rect x=\".5\" y=\".5\" width=\"9\" height=\"9\" fill=\"none\" stroke=\"currentColor\"/></svg>" +
        "<svg class=\"nk-r\" width=\"10\" height=\"10\" viewBox=\"0 0 10 10\"><rect x=\".5\" y=\"2.5\" width=\"7\" height=\"7\" fill=\"none\" stroke=\"currentColor\"/><path d=\"M2.5 2.5v-2h7v7h-2\" fill=\"none\" stroke=\"currentColor\"/></svg></button>" +
        "<button type=\"button\" class=\"nk-x\" data-a=\"close\" title=\"Close\" aria-label=\"Close\"><svg width=\"10\" height=\"10\" viewBox=\"0 0 10 10\"><path d=\"M0 0l10 10M10 0L0 10\" stroke=\"currentColor\"/></svg></button>";
}
