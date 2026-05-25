param([string]$pattern = '.*')
$body = @{ command='query_entities'; args=@{ entityType='BlockReference'; limit=5000 } } | ConvertTo-Json -Depth 5 -Compress
$r = Invoke-RestMethod -Uri 'http://localhost:12345/' -Method POST `
     -Headers @{ Authorization='Bearer default-secret-token' } `
     -ContentType 'application/json' -Body $body
$r.entities |
  Where-Object { $_.blockName -match $pattern } |
  Select-Object blockName, layer,
    @{n='x';e={[math]::Round($_.x,3)}},
    @{n='y';e={[math]::Round($_.y,3)}},
    @{n='rot';e={[math]::Round($_.rotation,1)}} |
  Sort-Object blockName, x, y |
  Format-Table -AutoSize
