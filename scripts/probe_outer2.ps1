$h=@{Authorization='Bearer default-secret-token'}
$b=@{command='query_entities';args=@{entityType='Line';layer='Muros';limit=20000}}|ConvertTo-Json -Depth 5
$L=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'

# Look near x = 1924.7 - 1924.85, y 938-943
$L.entities | Where-Object {
    [math]::Abs($_.endX - $_.startX) -lt 0.1 -and
    (($_.startX+$_.endX)/2) -gt 1924.6 -and (($_.startX+$_.endX)/2) -lt 1925.0 -and
    [math]::Min($_.startY,$_.endY) -lt 943 -and [math]::Max($_.startY,$_.endY) -gt 938
} | Select-Object @{N='x';E={[math]::Round((($_.startX+$_.endX)/2),4)}},
                  @{N='y1';E={[math]::Round([math]::Min($_.startY,$_.endY),3)}},
                  @{N='y2';E={[math]::Round([math]::Max($_.startY,$_.endY),3)}} |
  Sort-Object x | Format-Table -AutoSize
