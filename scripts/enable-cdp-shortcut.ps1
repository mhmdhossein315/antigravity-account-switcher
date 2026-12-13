$ErrorActionPreference = 'SilentlyContinue'
$sh = New-Object -ComObject WScript.Shell

$shortcuts = @(
    (Join-Path $env:USERPROFILE "Desktop\Antigravity.lnk"),
    (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Antigravity.lnk")
)

foreach ($lnk in $shortcuts) {
    if (Test-Path $lnk) {
        $sc = $sh.CreateShortcut($lnk)
        $args = if ($sc.Arguments) { $sc.Arguments.Trim() } else { "" }
        if ($args -notmatch '--remote-debugging-port') {
            $sc.Arguments = if ($args) { "$args --remote-debugging-port=0" } else { "--remote-debugging-port=0" }
            $sc.Save()
            Write-Output "Updated shortcut: $lnk -> $($sc.Arguments)"
        } else {
            Write-Output "Already configured: $lnk -> $($sc.Arguments)"
        }
    }
}
