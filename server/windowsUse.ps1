# Local stdin protocol. Runs once per session. No action accepts a command,
# program path, window title, shell expression or coordinate.
param([switch]$Probe, [switch]$Sample)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms,System.Drawing
$refs = @(
  [System.Windows.Automation.AutomationElement].Assembly.Location,
  [System.Windows.Automation.ControlType].Assembly.Location,
  [System.Windows.Rect].Assembly.Location,
  'System.Windows.Forms','System.Drawing','System','System.Core'
)
Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

public sealed class LaserLabWindow {
    // Native identity checks run at selection, before every observation, and again before a mutation.
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr w);
    [DllImport("user32")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32")] static extern IntPtr GetWindow(IntPtr w, int relation);
    [DllImport("user32")] static extern IntPtr GetAncestor(IntPtr w, int kind);
    [DllImport("user32")] static extern IntPtr GetLastActivePopup(IntPtr w);
    [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder dest, int n);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder dest, int n);
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr w, IntPtr after, string cls, string text);
    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr w, int attr, out int data, int size);
    delegate bool Visitor(IntPtr w, IntPtr param);
    [DllImport("user32")] static extern bool EnumWindows(Visitor visit, IntPtr param);
    [DllImport("advapi32")] static extern bool OpenProcessToken(IntPtr process, int access, out IntPtr token);
    [DllImport("advapi32")] static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int used);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);

    const string Desk="LaserLab practice desk", Calc="Calculator", Note="Untitled Notepad";
    string title, ticket, written="";
    IntPtr root, surface;
    int owner;
    string fingerprint;
    Dictionary<string,Node> previous;
    readonly bool probe, sample;
    readonly Dictionary<string,string> ownText=new Dictionary<string,string>();
    public LaserLabWindow(bool isolated, bool sampleApp) { probe=isolated; sample=isolated && sampleApp; }
    bool Custom { get { return sample || (title!=Note && title!=Calc && title!=Desk); } }
    static readonly Regex Sensitive=new Regex(
        @"passw|passcode|passphrase|keychain|keysafe|authenticat|authorize|credential|account|sign\s*(in|out|up)|log\s*(in|out)|secret|token|api[ _-]?key|private[ _-]?key|security|vault|bitwarden|keepass|lastpass|dashlane|proton|wallet|bank|invoice|payment|purchase|billing|checkout|clipboard|cookie|admin|password|terminal|console|powershell|prompt|shell|cmd\.exe|permission|settings|devtools|debugger|certificate|vpn|ssh|address bar|url|email|attachment|file picker|developer tools|\b(pin|otp|mfa|2fa|key|pay|pwd)\b",
        RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    static readonly Regex Dangerous=new Regex(
        @"delet|eras|remov|destroy|wipe|reset|uninstall|install|shut\s*down|restart|reboot|quit|close|exit|launch|execute|run command|publish|deploy|commit|push|send|post|submit|share|download|upload|export|import|attach|open|load file|file name|save|browse|overwrite|print|paste|copy|cut\b|unlock|confirm|allow|grant|accept|agree|purchas|order|subscribe|transfer|withdraw|connect|disconnect|\b(buy|yes|ok|run|format|rename|move|link|sync|apply)\b",
        RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    static readonly Regex Excluded=new Regex(
        @"explorer|applicationframehost|notepad|calc(ulator)?app|msedge|chrome|chromium|firefox|opera|brave|browser|mozilla|vivaldi|waterfox|iexplore|librewolf|torbrowser|edgewebview|webview|safari|vivaldi|arc\.exe|outlook|mail|thunderbird|excel|winword|onenote|powerpnt|office|pdf|acrobat|onedrive|dropbox|discord|whatsapp|slack|teams|telegram|signal|messenger|zoom|remote|mstsc|anydesk|teamviewer|vmware|virtualbox|putty|kitty|alacritty|wezterm|mintty|conhost|cmd\.exe|pwsh|wscript|cscript|regedit|taskmgr|wsl|docker|windows defender|malware|codex|visual studio|vscode|devenv|code\.exe|cursor|jetbrains|sublime|postman|github|crypto|ledger|teller|systemsettings|taskbar|explorer|wuauclt|control panel|control\.exe|mmc\.exe|wintab|msiexec|setup",
        RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
    static bool Plain(string text, int limit) {
        return !String.IsNullOrWhiteSpace(text) && text.Length<=limit && !Sensitive.IsMatch(text)
            && Regex.IsMatch(text,@"^[\p{L}\p{N} .,_!()+%:&?-]+$") && !Regex.IsMatch(text,@"\d{6}|[0-9a-z_-]{24}|[0-9a-z_-]{2,}\.(?:com|net|org|exe|txt|log|ini|io|json|docx|pdf)\b",RegexOptions.IgnoreCase);
    }
    static string DevName(string path, string windows, bool packaged) {
        if(packaged || path.StartsWith(windows+@"\",StringComparison.OrdinalIgnoreCase)
            || !Regex.IsMatch(path,@"^[a-zA-Z]:\\")) throw Blocked();
        string file=Path.GetFileName(path);
        var version=FileVersionInfo.GetVersionInfo(path);
        string signature=file+" "+version.OriginalFilename+" "+version.ProductName+" "+version.FileDescription;
        string name=Path.GetFileNameWithoutExtension(file);
        if(!Plain(name,40) || Excluded.IsMatch(signature) || Sensitive.IsMatch(signature)
            || name==Note || name==Desk || name==Calc || name=="frame") throw Blocked();
        return name;
    }
    static Exception Blocked() { return new InvalidOperationException("blocked"); }
    static int Owner(IntPtr w) {
        int pid;
        if(w==IntPtr.Zero || GetWindowThreadProcessId(w,out pid)==0) throw Blocked();
        return pid;
    }
    static string ClassName(IntPtr w) {
        var text=new StringBuilder(100);
        GetClassName(w,text,text.Capacity);
        return text.ToString();
    }
    static string Caption(IntPtr w) {
        var text=new StringBuilder(300);
        GetWindowText(w,text,text.Capacity);
        return text.ToString();
    }
    static bool Available(IntPtr w) {
        int cloaked;
        return w!=IntPtr.Zero && IsWindowVisible(w) && IsWindowEnabled(w) && !IsIconic(w)
            && GetAncestor(w,2)==w && GetWindow(w,4)==IntPtr.Zero && GetLastActivePopup(w)==w
            && DwmGetWindowAttribute(w,14,out cloaked,4)==0 && cloaked==0;
    }
    string Identity(IntPtr w, out string app) {
        int pid=Owner(w);
        using(var target=Process.GetProcessById(pid)) {
            IntPtr token;
            if(!OpenProcessToken(target.Handle,8,out token)) throw Blocked();
            try {
                int elevated, count;
                using(var id=new WindowsIdentity(token))
                using(var self=WindowsIdentity.GetCurrent()) {
                    if(!GetTokenInformation(token,20,out elevated,4,out count) || elevated!=0 || id.User!=self.User) throw Blocked();
                }
            } finally { CloseHandle(token); }
            string path=target.MainModule.FileName;
            string windows=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            string packages=Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)+@"\WindowsApps\";
            bool packaged=path.StartsWith(packages,StringComparison.OrdinalIgnoreCase);
            string rel=packaged?path.Substring(packages.Length):"";
            const string family=@"_[0-9.]+_(?:x64|x86|arm64)__8wekyb3d8bbwe\\";
            if(sample && w==root && pid==Process.GetCurrentProcess().Id) app="Desktop test fixture";
            else if(path.Equals(Path.Combine(windows,@"System32\ApplicationFrameHost.exe"),StringComparison.OrdinalIgnoreCase)) app="frame";
            else if(path.Equals(Path.Combine(windows,@"System32\Win32Calc.exe"),StringComparison.OrdinalIgnoreCase)
                || Regex.IsMatch(rel,@"^Microsoft\.WindowsCalculator"+family+@"(?:CalculatorApp\\)?CalculatorApp\.exe$",RegexOptions.IgnoreCase)) app=Calc;
            else if(path.Equals(Path.Combine(windows,@"System32\notepad.exe"),StringComparison.OrdinalIgnoreCase)
                || path.Equals(Path.Combine(windows,"notepad.exe"),StringComparison.OrdinalIgnoreCase)
                || Regex.IsMatch(rel,@"^Microsoft\.WindowsNotepad"+family+@"(?:Notepad\\)?Notepad\.exe$",RegexOptions.IgnoreCase)) app=Note;
            else app=DevName(path,windows,packaged);
            return w.ToInt64()+":"+pid+":"+target.StartTime.ToFileTimeUtc();
        }
    }

    // Enumerating uses native metadata only. No UIA tree is read before selection.
    string Bind(IntPtr w) {
        var cls=ClassName(w);
        if(!Available(w) || cls=="" || cls[0]=='#'
            || Regex.IsMatch(cls,"CabinetWClass|Progman|WorkerW|ConsoleWindow|CASCADIA|Chrome_WidgetWin|MozillaWindow|Dialog|Shell_|Taskbar|Credential",RegexOptions.IgnoreCase)) throw Blocked();
        string app;
        string token=Identity(w,out app);
        var sub=w;
        if(app=="frame") {
            sub=FindWindowEx(w,IntPtr.Zero,"Windows.UI.Core.CoreWindow",null);
            if(sub==IntPtr.Zero || GetAncestor(sub,2)!=w || !IsWindowVisible(sub)) throw Blocked();
            token+=":"+Identity(sub,out app);
            if(app!=Calc) throw Blocked();
        }
        string caption=Caption(w);
        if(app==Calc && caption!="Calculator") throw Blocked();
        if(app!=Calc && app!=Note && (String.IsNullOrWhiteSpace(caption) || caption.Length>=299
            || Excluded.IsMatch(caption) || Sensitive.IsMatch(caption)
            || Regex.IsMatch(caption,@"^(save|open|print|browse|select file|choose file|load file|delete|install|confirm|error)\b",RegexOptions.IgnoreCase))) throw Blocked();
        if(app==Note && (cls!="Notepad" || (caption!="Untitled - Notepad"
            && (written.Length==0 || (caption!="*Untitled - Notepad" && caption!="*"+written+" - Notepad" && caption!=written+" - Notepad"))))) throw Blocked();
        // A previously captured instance must not silently rebind to a new window.
        if(root!=IntPtr.Zero && ticket!=null && (root!=w || surface!=sub || app!=title || Owner(sub)!=owner)) throw Blocked();
        root=w; surface=sub; title=app; owner=Owner(sub);
        int rootPid;
        return token+":"+GetWindowThreadProcessId(w,out rootPid)+":"+Owner(sub);
    }
    public object[] List() {
        if(probe || root!=IntPtr.Zero) throw Blocked();
        var result=new List<object>();
        EnumWindows(delegate(IntPtr w,IntPtr p) {
            try {
                string key=Bind(w);
                result.Add(new {ticket=key, name=title});
            } catch { /* inaccessible window */ }
            return result.Count<16;
        },IntPtr.Zero);
        root=IntPtr.Zero; surface=IntPtr.Zero;
        return result.ToArray();
    }
    public void Open(string key) {
        if(probe || root!=IntPtr.Zero || !Regex.IsMatch(key,@"^[0-9:]{1,150}$")) throw Blocked();
        if(Bind(new IntPtr(long.Parse(key.Split(':')[0])))!=key) throw Blocked();
        ticket=key;
    }
    void Check() {
        if(root==IntPtr.Zero) throw Blocked();
        if(title==Desk) {
            if(!Available(root) || Owner(root)!=Process.GetCurrentProcess().Id || Caption(root)!=Desk) throw Blocked();
        } else if(Bind(root)!=ticket) throw Blocked();
    }

    // The opt-in practice form lives in this bridge process. Its only action
    // copies a message into a label. The process owns no other application.
    readonly ManualResetEvent ready=new ManualResetEvent(false);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,int flags,int rights,IntPtr security);
    [DllImport("user32")] static extern bool SetThreadDesktop(IntPtr desktop);
    public void Practice() {
        if(root!=IntPtr.Zero) throw Blocked();
        var worker=new Thread(delegate() {
            try {
                // Test-only desktop. Never switch the user's input desktop.
                if(probe) {
                    // Read/write objects, create windows and menus, enumerate. No switch or hook rights.
                    IntPtr isolated=CreateDesktop("LaserLab-"+Guid.NewGuid().ToString("N"),IntPtr.Zero,IntPtr.Zero,0,0x00c7,IntPtr.Zero);
                    if(isolated==IntPtr.Zero || !SetThreadDesktop(isolated)) return;
                }
                Application.EnableVisualStyles();
                using(var form=new Form {
                    Text=Desk, StartPosition=FormStartPosition.CenterScreen, ClientSize=new Size(500,280),
                    FormBorderStyle=FormBorderStyle.FixedSingle, MaximizeBox=false,
                    BackColor=Color.FromArgb(15,22,38), ForeColor=Color.White,
                    Font=new Font("Segoe UI",11), ShowInTaskbar=true }) {
                    var prompt=new Label { Text="Message", Left=24, Top=21, Width=440, Height=30 };
                    var field=new TextBox { AccessibleName="Message", Left=24, Top=55, Width=452, MaxLength=256, ShortcutsEnabled=false };
                    var show=new Button { AccessibleName="Show message", Text="Show message", Left=24, Top=105, Width=185, Height=42,
                        FlatStyle=FlatStyle.Flat, BackColor=Color.FromArgb(38,82,211), ForeColor=Color.White };
                    var output=new Label { Text="Ready", Left=24, Top=170, Width=452, Height=88, UseMnemonic=false, AutoEllipsis=true };
                    show.Click+=delegate { output.Text="Result: "+field.Text; };
                    form.Controls.AddRange(new Control[]{prompt,field,show,output});
                    if(sample) {
                        // Hidden test fixture: these are deliberately not part of the exposed UI.
                        form.Controls.Add(new Button {Text="Delete project", Left=216, Top=105, Width=120});
                        form.Controls.Add(new Button {Text="Open file", Left=340, Top=105, Width=120});
                        form.Controls.Add(new Button {Text="Invisible", Visible=false});
                        form.Controls.Add(new TextBox {AccessibleName="API key", Left=224, Top=14, Width=50});
                        form.Controls.Add(new TextBox {AccessibleName="Filled", Text="Private fixture", Left=290, Top=14, Width=50});
                        form.Controls.Add(new TextBox {AccessibleName="Hidden field", UseSystemPasswordChar=true, Visible=false});
                    }
                    form.Shown+=delegate {
                        // Windows may apply the hidden console's startup flag to the first form too.
                        if(!IsWindowVisible(form.Handle)) { form.Hide(); form.Show(); }
                        title=Desk; surface=root=form.Handle; owner=Owner(root); ready.Set();
                    };
                    Application.Run(form);
                }
            } catch { } finally { ready.Set(); }
        });
        worker.SetApartmentState(ApartmentState.STA);
        worker.IsBackground=true;
        worker.Start();
        if(!ready.WaitOne(4000) || root==IntPtr.Zero) throw Blocked();
        for(int n=0; n<30 && !Available(root); n++) Thread.Sleep(20);
        if(sample) ticket=Bind(root);
    }

    static readonly Dictionary<string,string> Keys=new Dictionary<string,string> {
        {"num0Button","0"},{"num1Button","1"},{"num2Button","2"},{"num3Button","3"},{"num4Button","4"},
        {"num5Button","5"},{"num6Button","6"},{"num7Button","7"},{"num8Button","8"},{"num9Button","9"},
        {"plusButton","Plus"},{"minusButton","Minus"},{"multiplyButton","Multiply"},{"divideButton","Divide"},
        {"equalButton","Equals"},{"decimalSeparatorButton","Decimal"},{"clearEntryButton","Clear entry"},
        {"clearButton","Clear"},{"negateButton","Negate"},{"backSpaceButton","Backspace"},
        {"invertButton","Reciprocal"},{"squareButton","Square"},{"squareRootButton","Square root"},{"percentButton","Percent"}
    };
    class Node {
        public string id=Guid.NewGuid().ToString("N");
        public string label, runtime;
        public object pattern;
        public AutomationElement item;
        public bool Edit {get{return pattern is ValuePattern;}}
        public object Info(){return new {id=id,label=label,role=Edit?"textbox":"button",canType=Edit};}
    }
    class State {
        public string text="";
        public List<string> status=new List<string>();
        public int budget=450;
        public StringBuilder stamp=new StringBuilder();
        public List<Node> controls=new List<Node>();
    }
    static string Runtime(AutomationElement a) {
        int[] ids=a.GetRuntimeId();
        if(ids==null || ids.Length==0) throw Blocked();
        return string.Join(",",ids);
    }
    void Inspect(AutomationElement item, State state) {
        var info=item.Current;
        if(info.IsOffscreen || !info.IsEnabled || info.IsPassword || !info.IsControlElement) return;
        var bounds=info.BoundingRectangle;
        if(bounds.IsEmpty || bounds.Width<1 || bounds.Height<1) return;
        var kind=info.ControlType;
        string label=null;
        object pattern=null;
        if(Custom) {
            if(kind!=ControlType.Text && kind!=ControlType.Edit && kind!=ControlType.Button) return;
            if(kind==ControlType.Text) {
                string status=info.Name;
                if(state.status.Count<6 && Plain(status,64) && !Dangerous.IsMatch(status)
                    && Regex.IsMatch(status,@"^(ready|status|result|done|success|complete|progress|paused|running|stopped|score|level|step|count|total|time|welcome|error)\b",RegexOptions.IgnoreCase))
                    state.status.Add(status);
                return;
            }
            string key=info.AutomationId;
            label=info.Name;
            if(!Plain(label,40) || Dangerous.IsMatch(label) || Dangerous.IsMatch(key) || Sensitive.IsMatch(key)) return;
            if(kind==ControlType.Button) {
                if(!item.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)) return;
            } else {
                if(!item.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)) return;
                var edit=((ValuePattern)pattern).Current;
                string own;
                ownText.TryGetValue(Runtime(item),out own);
                if(edit.IsReadOnly || edit.Value!=(own??"")) return;
                if(own!=null) state.stamp.Append("|typed:").Append(own);
            }
        } else if(kind==ControlType.Text && title==Desk) {
            string shown=info.Name;
            if(shown=="Ready" || shown=="Result: "+written) state.text=shown;
        } else if(kind==ControlType.Text && title==Calc && info.AutomationId=="CalculatorResults") {
            string result=info.Name;
            if(result.Length<=70 && Regex.IsMatch(result,@"^(?:Display is )?[-0-9., +eE%]+$")) state.text=result;
        } else if(kind==ControlType.Button) {
            if(title==Desk && info.Name=="Show message") label="Show message";
            if(title==Calc && !String.IsNullOrWhiteSpace(info.Name)) Keys.TryGetValue(info.AutomationId,out label);
            if(label==null || !item.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)) return;
        } else if((kind==ControlType.Edit || kind==ControlType.Document) && title!=Calc) {
            if(title==Desk && info.Name=="Message") label="Message";
            if(title==Note && (info.ClassName=="Edit" || info.ClassName.StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase))
                && (info.Name=="Text Editor" || info.Name=="Text editor" || info.Name=="Document")) label="Text editor";
            if(label==null || !item.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)) return;
            var field=((ValuePattern)pattern).Current;
            // Never observe or replace pre-existing text. A manual edit invalidates this lease.
            if(field.IsReadOnly || field.Value!=written) throw Blocked();
            if(title==Note || written.Length>0) state.text=label+": "+written;
        }
        if(label==null || pattern==null) return;
        var node=new Node {label=label,pattern=pattern,item=item,runtime=Runtime(item)};
        state.stamp.Append("|").Append(node.runtime).Append(":").Append(info.AutomationId).Append(":").Append(label);
        state.controls.Add(node);
    }
    void Walk(AutomationElement parent, State state,int depth) {
        if(depth>28) throw Blocked();
        var walker=TreeWalker.RawViewWalker;
        for(var child=walker.GetFirstChild(parent);child!=null;child=walker.GetNextSibling(child)) {
            if(--state.budget<0 || state.controls.Count>48) throw Blocked();
            var info=child.Current;
            if(info.ProcessId!=owner || info.IsOffscreen) continue;
            if(info.IsPassword) { if(Custom) throw Blocked(); continue; }
            if(Custom && (info.ControlType==ControlType.Document || info.ControlType==ControlType.Hyperlink
                || info.ControlType==ControlType.DataGrid || info.ControlType==ControlType.List)) continue;
            if(info.ControlType==ControlType.Window) throw Blocked();
            if(info.ControlType==ControlType.TitleBar || info.ControlType==ControlType.MenuBar ||
                info.ControlType==ControlType.Menu || info.ControlType==ControlType.ToolBar) continue;
            Inspect(child,state);
            Walk(child,state,depth+1);
        }
    }
    State Read() {
        Check();
        var container=AutomationElement.FromHandle(surface);
        if(container==null || container.Current.ProcessId!=owner || container.Current.IsPassword) throw Blocked();
        var state=new State();
        state.stamp.Append(Runtime(container)).Append("|").Append(Caption(root));
        Walk(container,state,0);
        Check();
        if(state.controls.Count==0 || (title==Note && state.controls.Count!=1)) throw new InvalidOperationException("unsupported");
        if(Custom) state.text=string.Join("\n",state.status);
        state.stamp.Append("|").Append(state.text);
        return state;
    }
    public object Observe() {
        previous=null;
        var state=Read();
        fingerprint=state.stamp.ToString();
        previous=new Dictionary<string,Node>();
        var controls=new List<object>();
        foreach(var node in state.controls) { previous.Add(node.id,node); controls.Add(node.Info()); }
        return new {title=title,text=state.text,controls=controls.ToArray()};
    }
    public void Act(string op,string id,string value) {
        var observed=previous;
        previous=null;
        Node old;
        if(observed==null || !observed.TryGetValue(id,out old)) throw new InvalidOperationException("changed");
        var state=Read();
        if(state.stamp.ToString()!=fingerprint) throw new InvalidOperationException("changed");
        var node=state.controls.Find(n=>n.runtime==old.runtime && n.label==old.label && n.Edit==old.Edit);
        if(node==null || !Automation.Compare(old.item,node.item)) throw new InvalidOperationException("changed");
        Check();
        var info=node.item.Current;
        if(info.ProcessId!=owner || info.IsOffscreen || info.IsPassword || !info.IsEnabled) throw Blocked();
        if(Custom && (info.Name!=node.label || Dangerous.IsMatch(info.AutomationId) || Sensitive.IsMatch(info.AutomationId))) throw Blocked();
        if(op=="click" && !node.Edit) {
            ((InvokePattern)node.pattern).Invoke();
            // Invoke may enqueue a UI event rather than complete it synchronously.
            Thread.Sleep(130);
        } else if(op=="type" && node.Edit && value!=null && value.Length<=256 && !Regex.IsMatch(value,@"[\p{Cc}\p{Cf}]")) {
            var field=(ValuePattern)node.pattern;
            string before=written;
            if(Custom) ownText.TryGetValue(node.runtime,out before);
            if(field.Current.IsReadOnly || field.Current.Value!=(before??"")) throw Blocked();
            field.SetValue(value);
            if(Custom) ownText[node.runtime]=value;
            else written=value;
        } else throw Blocked();
    }
}
'@

$bridge = [LaserLabWindow]::new([bool]$Probe,[bool]$Sample)
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    if ($line.Length -gt 4096) { throw 'blocked' }
    $request = ConvertFrom-Json -InputObject $line
    $value = $null
    switch -CaseSensitive ($request.op) {
      'list' { $value = $bridge.List() }
      'open' { $bridge.Open($request.ticket) }
      'desk' { $bridge.Practice() }
      'observe' { $value = $bridge.Observe() }
      'click' { $bridge.Act('click', $request.id, $null) }
      'type' { $bridge.Act('type', $request.id, $request.text) }
      default { throw 'blocked' }
    }
    $reply = @{ok = $true; value = $value}
  } catch {
    $code = $_.Exception.GetBaseException().Message
    if ($code -notin 'blocked','changed','unsupported') { $code = 'blocked' }
    $reply = @{ok = $false; error = $code}
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 5 -InputObject $reply))
}
