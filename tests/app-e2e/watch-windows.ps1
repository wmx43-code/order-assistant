param(
    [Parameter(Mandatory = $true)][int]$DriverId,
    [Parameter(Mandatory = $true)][string]$StopFile
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class DesktopWindows {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry {
        public uint Size, Usage, Pid;
        public IntPtr Heap;
        public uint Module, Threads, Parent;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string Name;
    }

    public class VisibleWindow {
        public int ProcessId;
        public string Handle;
        public string ClassName;
    }

    private delegate bool WindowCallback(IntPtr handle, IntPtr state);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool EnumWindows(WindowCallback callback, IntPtr state);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr handle, StringBuilder name, int capacity);
    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr handle, int attribute, out int value, int size);

    public static Dictionary<int, string> AppTree(int driver) {
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) throw new System.ComponentModel.Win32Exception();
        var entries = new List<ProcessEntry>();
        try {
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            if (!Process32FirstW(snapshot, ref entry)) throw new InvalidOperationException("Process snapshot is empty");
            do { entries.Add(entry); } while (Process32NextW(snapshot, ref entry));
        } finally { CloseHandle(snapshot); }

        var tree = new Dictionary<int, string>();
        var roots = new Queue<int>();
        foreach (var entry in entries) {
            if (entry.Parent == driver && String.Equals(entry.Name, "electron.exe", StringComparison.OrdinalIgnoreCase)) {
                roots.Enqueue((int)entry.Pid);
                tree.Add((int)entry.Pid, "app:" + entry.Name);
            }
        }
        while (roots.Count > 0) {
            int parent = roots.Dequeue();
            foreach (var entry in entries) {
                if (entry.Parent != parent || tree.ContainsKey((int)entry.Pid)) continue;
                tree.Add((int)entry.Pid, entry.Name);
                roots.Enqueue((int)entry.Pid);
            }
        }
        return tree;
    }

    public static List<VisibleWindow> ListVisible() {
        var windows = new List<VisibleWindow>();
        bool completed = EnumWindows((handle, state) => {
            if (!IsWindowVisible(handle)) return true;
            int cloaked;
            if (DwmGetWindowAttribute(handle, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
            uint pid;
            GetWindowThreadProcessId(handle, out pid);
            var name = new StringBuilder(256);
            GetClassName(handle, name, name.Capacity);
            windows.Add(new VisibleWindow { ProcessId = (int)pid, ClassName = name.ToString(), Handle = handle.ToInt64().ToString("x") });
            return true;
        }, IntPtr.Zero);
        if (!completed) throw new System.ComponentModel.Win32Exception();
        return windows;
    }
}
'@

function Test-ConsoleClass($ClassName) {
    return $ClassName -in @('ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS', 'PseudoConsoleWindow')
}

$baseline = @{}
foreach ($window in [DesktopWindows]::ListVisible()) {
    if (Test-ConsoleClass $window.ClassName) { $baseline[$window.Handle] = $window.ProcessId }
}

$timer = [Diagnostics.Stopwatch]::StartNew()
$samples = 0
$lastSample = 0
$maxGap = 0
$seen = @{}
$appWindows = @{}
$unexpected = @{}
[Console]::WriteLine('READY')

while (!(Test-Path -LiteralPath $StopFile) -and (Get-Process -Id $DriverId -ErrorAction SilentlyContinue)) {
    $now = $timer.ElapsedMilliseconds
    $maxGap = [Math]::Max($maxGap, $now - $lastSample)
    $lastSample = $now
    $samples++
    $tree = [DesktopWindows]::AppTree($DriverId)
    foreach ($entry in $tree.GetEnumerator()) { $seen[$entry.Value] = $true }
    foreach ($window in [DesktopWindows]::ListVisible()) {
        $key = "$($window.ProcessId):$($window.Handle)"
        $name = $null
        if ($tree.ContainsKey($window.ProcessId)) { $name = $tree[$window.ProcessId] }
        $isConsole = Test-ConsoleClass $window.ClassName
        if ($name -like 'app:*' -and $window.ClassName -eq 'Chrome_WidgetWin_1') {
            $appWindows[[string]$window.ProcessId] = $true
        } elseif ($name -or ($isConsole -and $baseline[$window.Handle] -ne $window.ProcessId)) {
            if (!$unexpected.ContainsKey($key)) {
                $unexpected[$key] = @{
                    pid = $window.ProcessId; process = $name; className = $window.ClassName
                    console = $isConsole; firstSeenMs = $now
                }
            }
        }
    }
    Start-Sleep -Milliseconds 50
}

@{
    samples = $samples; maxGapMs = $maxGap; durationMs = $timer.ElapsedMilliseconds
    appWindows = @($appWindows.Keys | Sort-Object); processes = @($seen.Keys | Sort-Object)
    baselineConsoleCount = $baseline.Count; unexpected = @($unexpected.Values)
} | ConvertTo-Json -Compress -Depth 4
