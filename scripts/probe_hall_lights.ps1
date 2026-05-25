$h=@{Authorization='Bearer default-secret-token'}
$b=@{command='query_entities';args=@{entityType='BlockReference';layer='E-ILUMINACION';limit=2000}}|ConvertTo-Json -Depth 5
$r=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'
"Total E-ILUMINACION: $($r.entities.Count)"
$r.entities | Where-Object { $_.x -gt 1933 -and $_.x -lt 1942 -and $_.y -gt 923 -and $_.y -lt 931 } | Select-Object blockName,x,y,layer | Format-Table -AutoSize
"---HALL3---"
$r.entities | Where-Object { $_.x -gt 1933 -and $_.x -lt 1942 -and $_.y -gt 938 -and $_.y -lt 946 } | Select-Object blockName,x,y,layer | Format-Table -AutoSize
