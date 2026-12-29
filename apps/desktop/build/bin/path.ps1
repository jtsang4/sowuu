# Adds the directory of this file to the PATH of the user, or removes it. The installer runs it.
param([ValidateSet('add', 'remove')][string]$Action)
$ErrorActionPreference = 'Stop'
if ($Action -eq 'add' -and $env:SOWUU_NO_MODIFY_PATH) { exit }

# [Environment] would replace variables such as %USERPROFILE% in the other entries by their values.
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  $kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }
  $others = [System.Collections.Generic.List[string]]::new()
  foreach ($entry in $path -split ';') {
    if ($entry -and $entry.TrimEnd('\') -ne $PSScriptRoot) { $others.Add($entry) }
  }
  if ($Action -eq 'add') { $others.Add($PSScriptRoot) }
  $new = $others -join ';'
  if ($new -eq $path) { exit }
  $key.SetValue('Path', $new, $kind)
} finally {
  $key.Close()
}

# This call tells open programs, such as the Explorer that starts terminals, to read the PATH again.
[Environment]::SetEnvironmentVariable('SOWUU_PATH_CHANGED', $null, 'User')
