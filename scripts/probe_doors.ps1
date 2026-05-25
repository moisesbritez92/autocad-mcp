$h=@{Authorization='Bearer default-secret-token'}
$b=@{command='query_entities';args=@{entityType='BlockReference';layer='Puertas';limit=2000}}|ConvertTo-Json -Depth 5
$D=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'

"Door blocks ($($D.count)):"
$D.entities | Select-Object blockName, @{N='x';E={[math]::Round($_.x,2)}}, @{N='y';E={[math]::Round($_.y,2)}}, rotation | Format-Table -AutoSize

"`nFor DIR. INVESTIGACION (id=1) bounds:"
"  xmin=1924.7574, ymin=938.6742, xmax=1929.0324, ymax=942.6560"
"  Door candidates within 0.5m of any wall edge:"
$xmin=1924.7574; $ymin=938.6742; $xmax=1929.0324; $ymax=942.656
$D.entities | ForEach-Object {
    $dB = [math]::Abs($_.y - $ymin); $dT = [math]::Abs($_.y - $ymax)
    $dL = [math]::Abs($_.x - $xmin); $dR = [math]::Abs($_.x - $xmax)
    $minD = [math]::Min([math]::Min($dB,$dT), [math]::Min($dL,$dR))
    if ($minD -lt 1.0 -and $_.x -gt ($xmin-1) -and $_.x -lt ($xmax+1) -and $_.y -gt ($ymin-1) -and $_.y -lt ($ymax+1)) {
        "  $($_.blockName) at ($([math]::Round($_.x,2)), $([math]::Round($_.y,2))) rot=$([math]::Round($_.rotation,1)) | dB=$([math]::Round($dB,2)) dT=$([math]::Round($dT,2)) dL=$([math]::Round($dL,2)) dR=$([math]::Round($dR,2))"
    }
}
