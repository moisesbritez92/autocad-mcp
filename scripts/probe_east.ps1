$h=@{Authorization='Bearer default-secret-token'}
# SALA DE REUNIONES centroid (from rooms.json id=15)
$d=Get-Content .\scripts\rooms.json -Raw|ConvertFrom-Json
$r=$d|Where-Object{$_.id -eq 15}
"Room: $($r.name)  cx=$($r.cx) cy=$($r.cy)"

# Query lines all layers; find verticals east of cx in y range close to cy
$b=@{command='query_entities';args=@{entityType='Line';limit=20000}}|ConvertTo-Json -Depth 5
$L=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'

$cx=[double]$r.cx; $cy=[double]$r.cy
$L.entities | Where-Object {
    [math]::Abs($_.endX - $_.startX) -lt 0.1 -and
    (($_.startX+$_.endX)/2) -gt $cx -and (($_.startX+$_.endX)/2) -lt ($cx+15) -and
    [math]::Min($_.startY,$_.endY) -lt ($cy+0.5) -and [math]::Max($_.startY,$_.endY) -gt ($cy-0.5)
} | Group-Object layer | Sort-Object Count -Desc | Format-Table Count,Name -AutoSize

"-- Polylines too:"
$b=@{command='query_entities';args=@{entityType='Polyline';limit=5000}}|ConvertTo-Json -Depth 5
$P=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'
$P.entities | Where-Object {
    $vs = $_.vertices
    if (-not $vs) { return $false }
    $hit = $vs | Where-Object { $_.x -gt $cx -and $_.x -lt ($cx+15) -and [math]::Abs($_.y - $cy) -lt 5 }
    return ($hit -ne $null -and $hit.Count -gt 0)
} | Group-Object layer | Format-Table Count,Name -AutoSize
