using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class LaserLab : Form {
    readonly Label headline = new Label(), details = new Label();
    readonly ProgressBar progress = new ProgressBar();
    readonly Button primary = new Button(), secondary = new Button();
    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    readonly bool smoke = Environment.GetEnvironmentVariable("LASERLAB_DESKTOP_SMOKE") == "1";
    readonly string url;
    Process worker;
    WebView2 view;
    readonly Size splash;
    bool ready, stopping, failed;
    string log;

    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool first;
        string id=@"Local\LaserLabDesktop-3ee7ce44";
        if(Environment.GetEnvironmentVariable("LASERLAB_DESKTOP_SMOKE")=="1") id+="-test-"+Environment.GetEnvironmentVariable("LASERLAB_PORT");
        using(var activate=new EventWaitHandle(false,EventResetMode.AutoReset,id+"-activate"))
        using(var instance=new Mutex(true,id,out first)) {
            if(!first) { activate.Set(); return; }
            using(var app=new LaserLab())
            using(var timer=new System.Windows.Forms.Timer { Interval=250 }) {
                timer.Tick += delegate {
                    if(!activate.WaitOne(0)) return;
                    if(app.WindowState==FormWindowState.Minimized) app.WindowState=FormWindowState.Normal;
                    app.Activate();
                };
                timer.Start();
                Application.Run(app);
            }
        }
    }
    LaserLab() {
        int port = 4288, testPort;
        if (smoke && Int32.TryParse(Environment.GetEnvironmentVariable("LASERLAB_PORT"),out testPort)
            && testPort >= 1024 && testPort <= 65535) port = testPort;
        url = "http://127.0.0.1:" + port;
        log = Path.Combine(root,"app",".data","Launcher.log");
        Text = "LaserLab";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Font = new Font("Segoe UI", 10F);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        BackColor = Color.FromArgb(10,19,33);
        ForeColor = Color.White;
        ClientSize = new Size(468,242);
        var logo = new PictureBox { Image=Image.FromFile(Path.Combine(root,"app","public","icon-192.png")), SizeMode=PictureBoxSizeMode.Zoom };
        logo.SetBounds(23,18,53,53);
        headline.Font = new Font("Segoe UI",16F, FontStyle.Bold);
        headline.SetBounds(84,26,370,40);
        details.ForeColor = Color.FromArgb(198,215,237);
        details.SetBounds(28,84,412,68);
        progress.SetBounds(28,154,412,5);
        progress.Style = ProgressBarStyle.Marquee;
        primary.SetBounds(252,180,188,40);
        secondary.SetBounds(28,180,145,40);
        foreach(var b in new Button[] {primary,secondary}) {
            b.FlatStyle=FlatStyle.Flat;
            b.FlatAppearance.BorderSize=0;
            b.BackColor=Color.FromArgb(33,53,80);
        }
        primary.BackColor=Color.FromArgb(116,212,255);
        primary.ForeColor=Color.FromArgb(7,20,42);
        primary.Click += delegate { if(failed) StartWorker(); };
        secondary.Click += delegate { if(failed && File.Exists(log)) Open(log); else Close(); };
        Controls.AddRange(new Control[] { logo,headline,details,progress,primary,secondary });
        AutoScaleMode=AutoScaleMode.Dpi;
        splash=ClientSize;
        Shown += delegate { StartWorker(); };
        FormClosing += Stop;
        if(smoke) {
            ShowInTaskbar=false;
            Opacity=0;
            var timer=new System.Windows.Forms.Timer { Interval=250 };
            timer.Tick += delegate { if(File.Exists(Path.Combine(root,"close-test"))) Close(); };
            timer.Start();
        }
    }
    void Open(string target) {
        try { Process.Start(new ProcessStartInfo(target){UseShellExecute=true}); }
        catch { details.Text="Open this location manually: " + target; }
    }
    async void StartWorker() {
        if(worker!=null || stopping) return;
        ready=failed=false;
        headline.Text="Starting LaserLab";
        details.Text="Preparing your workspace…";
        progress.Visible=true;
        primary.Text="Starting…";
        primary.Enabled=false;
        secondary.Text="Quit LaserLab";
        try {
            string home=Path.Combine(root,"app");
            Directory.CreateDirectory(Path.GetDirectoryName(log));
            File.WriteAllText(log,"Starting LaserLab.\r\n");
            bool needsRuntime=false;
            try { needsRuntime=String.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString()); }
            catch(WebView2RuntimeNotFoundException) { needsRuntime=true; }
            if(needsRuntime) {
                details.Text="Installing Microsoft WebView2. Please stay connected to the internet.";
                var install=new ProcessStartInfo(Path.Combine(root,"MicrosoftEdgeWebview2Setup.exe"),"/silent /install");
                install.UseShellExecute=false;
                install.CreateNoWindow=true;
                using(var setup=Process.Start(install)) await Task.Run(()=>setup.WaitForExit());
                if(IsDisposed || stopping) return;
                CoreWebView2Environment.GetAvailableBrowserVersionString();
                details.Text="Preparing your workspace…";
            }
            var info = new ProcessStartInfo(Path.Combine(root,"runtime","node.exe"),"windows.mjs --launch");
            info.WorkingDirectory=home;
            info.UseShellExecute=false;
            info.CreateNoWindow=true;
            info.RedirectStandardInput=true;
            info.RedirectStandardOutput=true;
            info.RedirectStandardError=true;
            info.StandardOutputEncoding=Encoding.UTF8;
            info.StandardErrorEncoding=Encoding.UTF8;
            foreach (string k in new string[]{"NODE_OPTIONS","NODE_PATH","LASERLAB_TEST","LASERLAB_PORT","LASERLAB_HEADLESS"})
                info.EnvironmentVariables.Remove(k);
            info.EnvironmentVariables["PATH"]=Path.Combine(root,"runtime")+";"+Environment.GetEnvironmentVariable("PATH");
            info.EnvironmentVariables["LASERLAB_DESKTOP_WINDOW"]="1";
            if(smoke) info.EnvironmentVariables["LASERLAB_PORT"]=new Uri(url).Port.ToString();
            var child=new Process {StartInfo=info,EnableRaisingEvents=true};
            worker=child;
            child.OutputDataReceived += (sender,args) => Post(child,()=>Line(args.Data));
            child.ErrorDataReceived += (sender,args) => Post(child,()=>Log(args.Data));
            child.Exited += (sender,args) => Post(child,()=> {
                worker=null;
                child.Dispose();
                Fail();
            });
            child.Start();
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
        } catch(Exception ex) {
            if(IsDisposed || stopping) return;
            if(worker!=null) {worker.Dispose();worker=null;}
            Log("Start failed: "+ex.GetType().Name);
            Fail();
            if(ex is WebView2RuntimeNotFoundException) details.Text="Microsoft WebView2 could not be installed. Check your internet connection and try again.";
        }
    }
    void Post(Process child, Action update) {
        try { BeginInvoke((Action)(()=> {if(worker==child && !stopping)update();})); }
        catch(InvalidOperationException) { }
    }
    void Line(string line) {
        if (line==null || ready) return;
        if (line.StartsWith("LL_STEP ")) {headline.Text=line.Substring(8);return;}
        if(line.StartsWith("LL_WINDOW ")) {
            if(!System.Text.RegularExpressions.Regex.IsMatch(line,@"^LL_WINDOW [0-9a-f]{64}$")) return;
            ready=true;
            details.Text="Opening your workspace…";
            ShowWorkspace(line.Substring(10));
        } else Log(line);
    }
    void Log(string line) {
        if(line==null || line.Contains("LL_WINDOW") || line.Contains("#access=")) return;
        try {File.AppendAllText(log,line+Environment.NewLine);} catch(IOException){}
    }
    static bool Local(Uri uri,Uri origin) {
        return uri.Scheme=="http" && uri.Host=="127.0.0.1" && uri.UserInfo=="" && uri.Port==origin.Port;
    }
    void External(Uri uri) {
        if((uri.Scheme=="https" || uri.Scheme=="http") && uri.UserInfo=="" && uri.Host!="")
            Open(uri.AbsoluteUri);
    }
    void Configure(CoreWebView2 core,Uri origin) {
        core.Settings.AreHostObjectsAllowed=false;
        core.Settings.IsWebMessageEnabled=false;
        core.Settings.IsStatusBarEnabled=false;
        core.NavigationStarting += (sender,e) => {
            Uri next;
            if(e.Uri=="about:blank" || e.Uri.StartsWith("blob:"+origin.GetLeftPart(UriPartial.Authority)+"/",StringComparison.Ordinal)) return;
            if(!Uri.TryCreate(e.Uri,UriKind.Absolute,out next)) { e.Cancel=true;return; }
            if(Local(next,origin)) return;
            e.Cancel=true;
            if(e.IsUserInitiated && !e.IsRedirected) External(next);
        };
        core.NewWindowRequested += (sender,e) => {
            e.Handled=true;
            Uri next;
            if(!e.IsUserInitiated || !Uri.TryCreate(e.Uri,UriKind.Absolute,out next)) return;
            if(next.Scheme=="http" && next.Host=="127.0.0.1" && next.UserInfo=="")
                BeginInvoke((Action)(()=>Preview(core.Environment,next)));
            else External(next);
        };
    }
    async void Preview(CoreWebView2Environment env, Uri next) {
        var child=new Form { Text="LaserLab Preview",Icon=Icon,Size=new Size(960,700),BackColor=BackColor };
        var preview=new WebView2 { Dock=DockStyle.Fill,DefaultBackgroundColor=BackColor };
        child.Controls.Add(preview);
        child.Show(this);
        try {
            await preview.EnsureCoreWebView2Async(env);
            if(child.IsDisposed) return;
            Configure(preview.CoreWebView2,next);
            preview.Source=next;
        } catch { child.Close(); Log("Preview could not open."); }
    }
    async void ShowWorkspace(string ticket) {
        var browser=new WebView2 { Dock=DockStyle.Fill,DefaultBackgroundColor=BackColor };
        view=browser;
        Controls.Add(browser);
        browser.SendToBack();
        try {
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(root,"app",".data","WebView2"));
            if(stopping || browser!=view) return;
            await browser.EnsureCoreWebView2Async(env);
            if(stopping || browser!=view) return;
            var core=browser.CoreWebView2;
            Configure(core,new Uri(url));
            core.NavigationCompleted += async (sender,e) => {
                if(!e.IsSuccess || browser!=view || stopping) return;
                try {
                    for(int n=0;n<120 && view==browser && !stopping;n++) {
                        if(await core.ExecuteScriptAsync("!location.hash && !!document.querySelector('textarea[aria-label=Message]')")=="true") {
                            Log("Desktop workspace rendered.");
                            return;
                        }
                        await Task.Delay(250);
                    }
                } catch(Exception ex) { if(!stopping) Log("Workspace check: "+ex.GetType().Name); }
            };
            var screen=Screen.FromControl(this).WorkingArea;
            FormBorderStyle=FormBorderStyle.Sizable;
            MaximizeBox=true;
            MinimumSize=new Size(520,420);
            Width=Math.Min(1420,screen.Width*93/100);
            Height=Math.Min(960,screen.Height*88/100);
            CenterToScreen();
            foreach(Control item in Controls) if(item!=browser) item.Hide();
            browser.BringToFront();
            browser.Source=new Uri(url+"/lab#access="+ticket);
            browser.Focus();
        } catch(Exception ex) {
            if(stopping || browser!=view) return;
            Log("WebView2 failed: "+ex.GetType().Name+" "+ex.HResult);
            ShutDownWorker();
            Fail();
            details.Text="Couldn’t open your workspace. Check Microsoft Edge WebView2 Runtime and try again.";
        }
    }
    void Fail() {
        if(view!=null) {
            foreach(var child in OwnedForms) child.Close();
            view.Dispose();
            view=null;
            WindowState=FormWindowState.Normal;
            MinimumSize=Size.Empty;
            FormBorderStyle=FormBorderStyle.FixedSingle;
            MaximizeBox=false;
            ClientSize=splash;
            CenterToScreen();
            foreach(Control item in Controls) item.Show();
        }
        ready=false;failed=true;
        headline.Text="Couldn’t start LaserLab";
        details.Text="Check your connection, disk space and whether another copy is running. The log has more details.";
        progress.Visible=false;
        primary.Text="Try Again";primary.Enabled=true;
        secondary.Text=File.Exists(log)?"View Log":"Close";
    }
    void Stop(object sender, FormClosingEventArgs e) {
        if(stopping) return;
        if(worker!=null && !smoke && e.CloseReason==CloseReason.UserClosing && MessageBox.Show(this,
           "Stop LaserLab? Running jobs may be interrupted.", "LaserLab",MessageBoxButtons.YesNo,
           MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes){e.Cancel=true;return;}
        stopping=true;
        ShutDownWorker();
    }
    void ShutDownWorker() {
        if(worker==null) return;
        try {
            if(!worker.HasExited) {
                worker.StandardInput.Close();
                if(!worker.WaitForExit(4500)) worker.Kill();
            }
        } catch(InvalidOperationException) {}
        catch(IOException) {}
        worker.Dispose();
        worker=null;
    }
}
