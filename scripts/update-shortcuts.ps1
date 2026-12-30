$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$iconPath = Join-Path $projectRoot 'assets\icon.ico'

if (-not (Test-Path -LiteralPath $iconPath)) {
  throw "Icon file not found: $iconPath"
}

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcuts = @(
  (Join-Path $desktop '启动拾页.cmd - 快捷方式.lnk'),
  (Join-Path $projectRoot '启动拾页.cmd - 快捷方式.lnk')
)

$wsh = New-Object -ComObject WScript.Shell
$updated = @()

foreach ($lnkPath in $shortcuts) {
  if (Test-Path -LiteralPath $lnkPath) {
    $sc = $wsh.CreateShortcut($lnkPath)
    $sc.IconLocation = "$iconPath,0"
    $sc.Save()
    $updated += $lnkPath
    Write-Host "Updated shortcut icon: $lnkPath -> $iconPath,0"
  }
}

# Notify Windows Explorer to refresh shortcut & desktop icon cache immediately.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ShellIconNotify {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern void SHChangeNotify(uint wEventId, uint uFlags, string dwItem1, IntPtr dwItem2);
}
"@

foreach ($lnkPath in $updated) {
  [ShellIconNotify]::SHChangeNotify(0x00002000, 0x0005, $lnkPath, [IntPtr]::Zero)
}
[ShellIconNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
Write-Host "Shell icon cache refresh triggered."
