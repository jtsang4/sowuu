# Adds the directory of this file to the PATH of the user, or removes it. The installer runs it.
param([ValidateSet('add', 'remove')][string]$Action)
$ErrorActionPreference = 'Stop'
if ($Action -eq 'add' -and $env:SOWUU_NO_MODIFY_PATH) { exit }

# [Environment] would replace variables such as %USERPROFILE% in the other entries by their values.
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }
$others = @($path -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $PSScriptRoot })
$entries = if ($Action -eq 'add') { $others + $PSScriptRoot } else { $others }
$new = $entries -join ';'
if ($new -eq $path) { exit }
$key.SetValue('Path', $new, $kind)
$key.Close()

# This call tells open programs, such as the Explorer that starts terminals, to read the PATH again.
[Environment]::SetEnvironmentVariable('SOWUU_PATH_CHANGED', $null, 'User')
