param(
    [Parameter(Mandatory)][int]$TargetPid,
    [Parameter(Mandatory)][ValidateSet('Cancel','Open','Save','Overwrite')][string]$Action,
    [string]$Destination,
    [string]$DialogTitle
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class ScodexSaveWindows {
    private const uint WmClose = 0x0010, WmCommand = 0x0111, WmSetText = 0x000C, WmGetText = 0x000D, BmClick = 0x00F5;
    private delegate bool EnumProc(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr state);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr window, int controlId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, string text, uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetControlText(IntPtr window, uint message, IntPtr wParam, StringBuilder text, uint flags, uint timeout, out IntPtr result);

    public static IntPtr[] Dialogs(uint owner) {
        var windows = new List<IntPtr>();
        EnumWindows(delegate(IntPtr window, IntPtr state) {
            uint processId;
            GetWindowThreadProcessId(window, out processId);
            if (processId == owner && IsWindowVisible(window) && ClassName(window) == "#32770") windows.Add(window);
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }
    private static IntPtr[] Controls(IntPtr parent) {
        var children = new List<IntPtr>();
        EnumChildWindows(parent, delegate(IntPtr window, IntPtr state) {
            if (IsWindowVisible(window)) children.Add(window);
            return true;
        }, IntPtr.Zero);
        return children.ToArray();
    }
    private static string ClassName(IntPtr window) {
        var text = new StringBuilder(256);
        GetClassName(window, text, text.Capacity);
        return text.ToString();
    }
    public static string Title(IntPtr window) {
        var text = new StringBuilder(512);
        GetWindowText(window, text, text.Capacity);
        return text.ToString();
    }
    public static IntPtr FilenameEdit(IntPtr parent, int controlId) {
        foreach (var control in Controls(parent)) {
            if (ClassName(control) == "Edit" && GetDlgCtrlID(control) == controlId) return control;
        }
        return IntPtr.Zero;
    }
    public static string DescribeControls(IntPtr parent) {
        var details = new List<string>();
        foreach (var control in Controls(parent)) {
            string type = ClassName(control);
            if (type == "Edit" || type == "Button" || type == "ComboBox" || type == "DirectUIHWND")
                details.Add(type + "=" + GetDlgCtrlID(control));
        }
        return String.Join(" ", details.ToArray());
    }
    public static IntPtr[] Buttons(IntPtr parent) {
        var buttons = new List<IntPtr>();
        foreach (var control in Controls(parent)) {
            if (ClassName(control) == "Button") buttons.Add(control);
        }
        return buttons.ToArray();
    }
    public static string ButtonText(IntPtr button) {
        var text = new StringBuilder(256);
        IntPtr response;
        return GetControlText(button, WmGetText, new IntPtr(text.Capacity), text, 2, 2000, out response) == IntPtr.Zero
            ? String.Empty : text.ToString();
    }
    public static bool ClickButton(IntPtr button) {
        return PostMessage(button, BmClick, IntPtr.Zero, IntPtr.Zero);
    }
    public static bool SetFilename(IntPtr edit, string value) {
        IntPtr response;
        return SendMessageTimeout(edit, WmSetText, IntPtr.Zero, value, 2, 2000, out response) != IntPtr.Zero && response != IntPtr.Zero;
    }
    public static bool Close(IntPtr window) {
        return PostMessage(window, WmClose, IntPtr.Zero, IntPtr.Zero);
    }
    public static bool Press(IntPtr window, int buttonId) {
        IntPtr button = GetDlgItem(window, buttonId);
        return button != IntPtr.Zero
            ? PostMessage(button, BmClick, IntPtr.Zero, IntPtr.Zero)
            : PostMessage(window, WmCommand, new IntPtr(buttonId), IntPtr.Zero);
    }
}
'@
$dialogName = if ($DialogTitle) { $DialogTitle } else { [string]::Concat([char[]]@(0x53e6,0x5b58,0x4ea7,0x7269,0x526f,0x672c)) }
$confirmName = [string]::Concat([char[]]@(0x786e,0x8ba4,0x53e6,0x5b58))

function Wait-Handle([scriptblock]$Find, [string]$Label) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ($timer.Elapsed.TotalSeconds -lt 8) {
        $handle = & $Find
        if ($handle) { return $handle }
        Start-Sleep -Milliseconds 100
    }
    $observed = foreach ($handle in [ScodexSaveWindows]::Dialogs($TargetPid)) {
        [ScodexSaveWindows]::Title($handle) + ' (' + [ScodexSaveWindows]::DescribeControls($handle) + ')'
    }
    throw ($Label + ' unavailable. Dialogs = ' + ($observed -join ' | '))
}

$dialog = Wait-Handle {
    foreach ($handle in [ScodexSaveWindows]::Dialogs($TargetPid)) {
        if ([ScodexSaveWindows]::Title($handle) -eq $dialogName) { return $handle }
    }
} 'Scodex native file dialog'
if ($Action -eq 'Cancel') {
    if (-not [ScodexSaveWindows]::Close($dialog)) { throw 'Native dialog could not be closed.' }
    return
}
$controlId = if ($Action -eq 'Open') { 1148 } else { 1001 }
$filename = Wait-Handle {
    $edit = [ScodexSaveWindows]::FilenameEdit($dialog, $controlId)
    if ($edit -ne [IntPtr]::Zero) { return $edit }
} 'Filename edit control'
if (-not [ScodexSaveWindows]::SetFilename($filename, $Destination)) { throw 'Native dialog rejected the test filename.' }
if (-not [ScodexSaveWindows]::Press($dialog, 1)) { throw 'Could not activate the native file dialog confirmation.' }
if ($Action -eq 'Overwrite') {
    $confirm = Wait-Handle {
        foreach ($handle in [ScodexSaveWindows]::Dialogs($TargetPid)) {
            $title = [ScodexSaveWindows]::Title($handle)
            if ($handle -ne $dialog -and ($title.Contains($confirmName) -or $title -eq 'Confirm Save As')) { return $handle }
        }
    } 'Native overwrite confirmation'
    Write-Output ('Native confirmation: ' + [ScodexSaveWindows]::Title($confirm) + ' (' + [ScodexSaveWindows]::DescribeControls($confirm) + ')')
    $controls = foreach ($handle in [ScodexSaveWindows]::Buttons($confirm)) {
        [pscustomobject]@{ Handle = $handle; Label = [ScodexSaveWindows]::ButtonText($handle) }
    }
    $affirmative = @($controls | Where-Object { $_.Label -match '^(\u662f|\u66ff\u6362|&?yes|&?replace)(?=[\s(&]|$)' })
    if ($affirmative.Count -ne 1) {
        $observed = $controls | ForEach-Object { '[' + $_.Label + ']' }
        throw ('Could not identify one affirmative button: ' + ($observed -join ' | '))
    }
    Write-Output ('Affirmative button: ' + $affirmative[0].Label)
    if (-not [ScodexSaveWindows]::ClickButton($affirmative[0].Handle)) { throw 'Could not activate the native overwrite confirmation.' }
    $null = Wait-Handle {
        $open = [ScodexSaveWindows]::Dialogs($TargetPid)
        if ($confirm -notin $open -and $dialog -notin $open) { return $true }
    } 'Close of save and confirm dialogs'
}
