$path = Join-Path $PSScriptRoot 'rooms.json'
$rooms = Get-Content $path -Raw | ConvertFrom-Json
$fixed = 0
$result = foreach ($r in $rooms) {
    $hasDoor = $false
    foreach ($prop in $r.PSObject.Properties) { if ($prop.Name -eq 'door') { $hasDoor = $true; break } }
    if (-not $hasDoor) {
        $r | Add-Member -NotePropertyName door -NotePropertyValue $null
        $fixed++
    }
    $hasNotes = $false
    foreach ($prop in $r.PSObject.Properties) { if ($prop.Name -eq 'notes') { $hasNotes = $true; break } }
    if (-not $hasNotes) { $r | Add-Member -NotePropertyName notes -NotePropertyValue '' }
    $r
}
$result | ConvertTo-Json -Depth 8 | Set-Content $path -Encoding UTF8
"Filas con door añadido: $fixed"
