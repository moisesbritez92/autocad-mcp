$h=@{Authorization='Bearer default-secret-token'}
$b=@{command='list_layers';args=@{}}|ConvertTo-Json
$r=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'
$r.layers | Where-Object { $_.name -like 'E-*' } | Select-Object name,isOff,isFrozen,color | Format-Table -AutoSize
