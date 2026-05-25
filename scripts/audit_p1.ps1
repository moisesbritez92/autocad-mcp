$d = Get-Content .\scripts\rooms.json -Raw | ConvertFrom-Json
$p1 = $d | Where-Object { $_.floor -eq 'P1' }
"Total P1: $($p1.Count)"
"Con bounds: $(($p1 | Where-Object { $_.bounds }).Count)"
"Con door:   $(($p1 | Where-Object { $_.door  }).Count)"
""
$p1 | ForEach-Object {
    '{0,3} {1,-10} {2,-35} bounds={3} door={4}' -f $_.id, $_.type, $_.name, ([bool]$_.bounds), ([bool]$_.door)
}
