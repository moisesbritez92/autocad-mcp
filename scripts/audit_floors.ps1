$r = Get-Content (Join-Path $PSScriptRoot 'rooms.json') -Raw | ConvertFrom-Json
$r | Group-Object floor | Select-Object Name,Count | Format-Table -AutoSize
