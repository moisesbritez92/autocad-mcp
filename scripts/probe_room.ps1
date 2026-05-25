$h=@{Authorization='Bearer default-secret-token'}
$cx=1931.16; $cy=947.47  # DIR. CALIDAD center
$tol=0.5

# Get ALL lines and find those that pass close to a perpendicular ray from (cx,cy)
$b=@{command='query_entities';args=@{entityType='Line';limit=20000}}|ConvertTo-Json -Depth 5
$r=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'

"East ray (vert walls with x>$cx, y in range, x within 5m):"
$r.entities | Where-Object {
    [math]::Abs($_.endX - $_.startX) -lt 0.1 -and
    $_.startX -gt $cx -and ($_.startX - $cx) -lt 5 -and
    $cy -ge ([math]::Min($_.startY,$_.endY) - $tol) -and
    $cy -le ([math]::Max($_.startY,$_.endY) + $tol)
} | Select-Object layer,startX,startY,endY | Sort-Object startX | Select-Object -First 10 | Format-Table -AutoSize

"West ray (vert walls with x<$cx):"
$r.entities | Where-Object {
    [math]::Abs($_.endX - $_.startX) -lt 0.1 -and
    $_.startX -lt $cx -and ($cx - $_.startX) -lt 5 -and
    $cy -ge ([math]::Min($_.startY,$_.endY) - $tol) -and
    $cy -le ([math]::Max($_.startY,$_.endY) + $tol)
} | Select-Object layer,startX,startY,endY | Sort-Object {-$_.startX} | Select-Object -First 10 | Format-Table -AutoSize
