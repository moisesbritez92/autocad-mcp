$h=@{Authorization='Bearer default-secret-token'}
foreach ($et in 'Polyline','Polyline2d','Polyline3d','Line') {
    $b=@{command='query_entities';args=@{entityType=$et;layer='Muros';limit=5000}}|ConvertTo-Json -Depth 5
    $r=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'
    "$et : $($r.count)"
}
