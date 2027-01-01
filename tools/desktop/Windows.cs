using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal sealed class LaserLab : Form {
    readonly Label headline = new Label(), details = new Label();
    readonly ProgressBar progress = new ProgressBar();
    readonly Button primary = new Button(), secondary = new Button();
    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    readonly bool smoke = Environment.GetEnvironmentVariable("LASERLAB_DESKTOP_SMOKE") == "1";
    readonly string url;
    Process worker;
    bool ready, stopping, failed;
    string log;

    [STAThread] static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool first;
        using(var instance=new Mutex(true,@"Local\LaserLabDesktop-3ee7ce44",out first)) {
            if(!first) {
                Process.Start(new ProcessStartInfo("http://127.0.0.1:4288/lab"){UseShellExecute=true});
                return;
            }
            Application.Run(new LaserLab());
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
        primary.Click += delegate { if(ready) Open(url+"/lab"); else if(failed) StartWorker(); };
        secondary.Click += delegate { if(failed && File.Exists(log)) Open(log); else Close(); };
        Controls.AddRange(new Control[] { logo,headline,details,progress,primary,secondary });
        AutoScaleMode=AutoScaleMode.Dpi;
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
    void StartWorker() {
        if(worker!=null || stopping) return;
        ready=failed=false;
        headline.Text="Starting LaserLab";
        details.Text="Your workspace will open in your browser. Keep this window open while you work.";
        progress.Visible=true;
        primary.Text="Starting…";
        primary.Enabled=false;
        secondary.Text="Quit LaserLab";
        try {
            string home=Path.Combine(root,"app");
            Directory.CreateDirectory(Path.GetDirectoryName(log));
            File.WriteAllText(log,"Starting LaserLab.\r\n");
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
            if(smoke) {
                info.EnvironmentVariables["LASERLAB_HEADLESS"]="1";
                info.EnvironmentVariables["LASERLAB_PORT"]=new Uri(url).Port.ToString();
            }
            var child=new Process {StartInfo=info,EnableRaisingEvents=true};
            worker=child;
            child.OutputDataReceived += (sender,args) => Post(child,()=>Line(args.Data));
            child.ErrorDataReceived += (sender,args) => Post(child,()=>Line(args.Data));
            child.Exited += (sender,args) => Post(child,()=> {
                worker=null;
                child.Dispose();
                Fail();
            });
            child.Start();
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
        } catch {
            if(worker!=null) {worker.Dispose();worker=null;}
            Fail();
        }
    }
    void Post(Process child, Action update) {
        try { BeginInvoke((Action)(()=> {if(worker==child && !stopping)update();})); }
        catch(InvalidOperationException) { }
    }
    void Line(string line) {
        if (line==null || ready) return;
        if (line.StartsWith("LL_STEP ")) {headline.Text=line.Substring(8);return;}
        if(line.StartsWith("LaserLab is available at ") || line=="LaserLab is already running.") {
            ready=true;
            progress.Visible=false;
            headline.Text="LaserLab is running";
            primary.Text="Open Workspace";
            primary.Enabled=true;
            details.Text="You can minimize this window while you work. Choose Quit LaserLab when your jobs are finished.";
        } else if (!line.Contains("#access=")) {
            try {File.AppendAllText(log,line+Environment.NewLine);} catch(IOException){}
        }
    }
    void Fail() {
        ready=false;failed=true;
        headline.Text="Couldn’t start LaserLab";
        details.Text="Check your connection, disk space and whether another copy is running. The log has more details.";
        progress.Visible=false;
        primary.Text="Try Again";primary.Enabled=true;
        secondary.Text=File.Exists(log)?"View Log":"Close";
    }
    void Stop(object sender, FormClosingEventArgs e) {
        if(stopping || worker==null) return;
        if(!smoke && e.CloseReason==CloseReason.UserClosing && MessageBox.Show(this,
           "Stop LaserLab? Running jobs may be interrupted.", "LaserLab",MessageBoxButtons.YesNo,
           MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes){e.Cancel=true;return;}
        stopping=true;
        if(worker==null) return;
        try {
            if(!worker.HasExited) {
                worker.StandardInput.Close();
                if(!worker.WaitForExit(4500)) worker.Kill();
            }
        } catch(InvalidOperationException) {}
        catch(IOException) {}
        worker.Dispose();
    }
}
