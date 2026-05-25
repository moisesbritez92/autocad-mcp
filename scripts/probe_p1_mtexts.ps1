$h=@{Authorization='Bearer default-secret-token'}
$b=@{command='query_entities';args=@{entityType='MText';limit=500}}|ConvertTo-Json -Depth 5
$M=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'

function Clean($t){ if(-not $t){return ''}; ($t -replace '\\f[^;]*;','' -replace '\\H[\d\.]+x?;?','' -creplace '\\P',' ' -replace '\\[A-Za-z]+\d*;',' ' -replace '\\[A-Za-z]','' -replace '[\{\}]','' -replace '\s+',' ').Trim().ToUpper() }
function Floor($x,$y){ if($x -lt 1962){if($y -lt 905){'PB'}else{'P1'}}elseif($x -lt 2005){if($y -lt 905){'P2'}else{'P3'}}else{'AZ'} }

$M.entities | ForEach-Object {
    $t=Clean $_.text
    if(-not $t){return}
    if($_.x -lt 1920 -or $_.x -gt 2050 -or $_.y -lt 870 -or $_.y -gt 985){return}
    [pscustomobject]@{ floor=Floor $_.x $_.y; text=$t; x=[math]::Round($_.x,2); y=[math]::Round($_.y,2) }
} | Where-Object { $_.floor -eq 'P1' } | Sort-Object text | Format-Table -AutoSize
