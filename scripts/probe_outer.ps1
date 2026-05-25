$h=@{Authorization='Bearer default-secret-token'}
# Find ALL lines/polylines with x ≈ 1924.76 in P1 area
$b=@{command='query_entities';args=@{entityType='Line';limit=20000}}|ConvertTo-Json -Depth 5
$L=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'

$b=@{command='query_entities';args=@{entityType='Polyline';limit=5000}}|ConvertTo-Json -Depth 5
$P=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'

"=== Lines vertical near x=1924.76 (y in 938..943) ==="
$L.entities | Where-Object {
    [math]::Abs($_.endX - $_.startX) -lt 0.1 -and
    [math]::Abs((($_.startX+$_.endX)/2) - 1924.76) -lt 0.5 -and
    [math]::Min($_.startY,$_.endY) -lt 943 -and [math]::Max($_.startY,$_.endY) -gt 938
} | Group-Object layer | Sort-Object Count -Desc | Format-Table Count,Name -AutoSize

"=== Polylines containing x=1924.76 (any layer) in P1 area (y 920..950) ==="
$P.entities | Where-Object {
    $vs = $_.vertices
    if (-not $vs) { return $false }
    $hasX = $vs | Where-Object { [math]::Abs($_.x - 1924.76) -lt 0.5 -and $_.y -gt 920 -and $_.y -lt 960 }
    return ($hasX -ne $null -and $hasX.Count -gt 0)
} | Group-Object layer | Format-Table Count,Name -AutoSize
