# Used only by smoke-windows-folder.mjs on its own disposable browser.
param([int]$ChromeId, [string]$Folder, [ValidateSet('Cancel','Select')][string]$Action)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$property = [System.Windows.Automation.AutomationElement]
$any = [System.Windows.Automation.Condition]::TrueCondition
$children = [System.Windows.Automation.TreeScope]::Children
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$process = New-Object System.Windows.Automation.PropertyCondition($property::ProcessIdProperty, $ChromeId)
$leaf = Split-Path $Folder -Leaf
if ($leaf -notmatch '^tellry-permission-[a-zA-Z0-9]{6}$' -or (Split-Path $Folder) -ne (Split-Path $PSScriptRoot) -or (Get-ChildItem -Force -LiteralPath $Folder)) { throw 'Unexpected test destination' }
function Invoke-TestButton ($Control) {
  if (!$Control) { throw 'Missing test button' }
  if ($Control.Current.NativeWindowHandle -and $Control.Current.ClassName -eq 'Button') {
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class TestDialog { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); }'
    [void][TestDialog]::PostMessage([IntPtr]$Control.Current.NativeWindowHandle, 245, [IntPtr]::Zero, [IntPtr]::Zero)
  } else { $Control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
}
for ($n = 0; $n -lt 40; $n++) {
  Start-Sleep -Milliseconds 200
  $dialog = $root.FindAll($children, $process) | Where-Object { $_.Current.ClassName -eq '#32770' }
  if (!$dialog) {
    $class = New-Object System.Windows.Automation.PropertyCondition($property::ClassNameProperty, '#32770')
    foreach ($window in $root.FindAll($children, $process)) {
      $dialog = $window.FindFirst($descendants, $class)
      if ($dialog) { break }
    }
  }
  if ($dialog) { break }
}
if (!$dialog) { throw 'No folder dialog in this test browser' }
Start-Sleep -Milliseconds 500
$controls = $dialog.FindAll($descendants, $any)
if ($Action -eq 'Cancel') {
  Invoke-TestButton ($controls | Where-Object { $_.Current.AutomationId -eq '2' -and $_.Current.Name -eq 'Cancel' } | Select-Object -First 1)
  Write-Output 'Cancelled the test picker'
  return
}
$inputBox = $controls | Where-Object { $_.Current.ClassName -eq 'Edit' -and $_.Current.AutomationId -eq '1152' } | Select-Object -First 1
if (!$inputBox) { throw 'No folder input' }
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class TestInput { [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string text); }'
if (![TestInput]::SendMessage([IntPtr]$inputBox.Current.NativeWindowHandle, 12, [IntPtr]::Zero, $Folder).ToInt64()) { throw 'Test destination not set' }
Invoke-TestButton ($controls | Where-Object { $_.Current.AutomationId -eq '1' -and $_.Current.Name -match 'Select Folder|Open' } | Select-Object -First 1)
Start-Sleep -Milliseconds 2000
for ($n = 0; $n -lt 25; $n++) {
  Start-Sleep -Milliseconds 180
  $matched = $false
  foreach ($window in $root.FindAll($children, $process)) {
    $items = $window.FindAll($descendants, $any)
    if (!($items | Where-Object { $_.Current.Name.Contains($leaf) })) { continue }
    $matched = $true
    $button = $items | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and $_.Current.Name -match '^Allow( changes| editing| access)?$' } | Select-Object -First 1
    if ($button -and $button.Current.IsEnabled) {
      Write-Output $button.Current.Name
      Invoke-TestButton $button
      Start-Sleep -Milliseconds 1600
    }
  }
  if (!$matched) { return }
}
