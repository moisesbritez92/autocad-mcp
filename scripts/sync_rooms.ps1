param([string]$Floor = 'P1')

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$h=@{Authorization='Bearer default-secret-token'}

function Send-Cmd($cmd, $params) {
    $b=@{command=$cmd;args=$params}|ConvertTo-Json -Depth 8 -Compress
    $r=Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'
    return $r
}
function Clean($t){ if(-not $t){return ''}; ($t -replace '\\f[^;]*;','' -replace '\\H[\d\.]+x?;?','' -creplace '\\P',' ' -replace '\\[A-Za-z]+\d*;',' ' -replace '\\[A-Za-z]','' -replace '[\{\}]','' -replace '\s+',' ').Trim().ToUpper() }
function Floor([double]$x,[double]$y){ if($x -lt 1962){if($y -lt 905){'PB'}else{'P1'}}elseif($x -lt 2005){if($y -lt 905){'P2'}else{'P3'}}else{'AZ'} }
function Classify($txt){
    if($txt -match '^HALL')                                  {return 'HALL'}
    if($txt -match 'ELEVADOR|ASCENSOR|ESCALERA')              {return 'CIRCULACION'}
    if($txt -match 'SS\.HH|MASCULINO|FEMENINO|INCLUSIVO')     {return 'BANO'}
    if($txt -match 'JARD')                                    {return 'JARDIN'}
    if($txt -match 'SISTEMA')                                 {return 'SISTEMA'}
    if($txt -match 'CAJA FUERTE')                             {return 'BOVEDA'}
    if($txt -match 'ARCHIVO|FOTOCOPIA|PATRIMONIO|LIBRER')     {return 'SERVICIO'}
    if($txt -match 'ENFERMER|LACTANCIA')                      {return 'SALUD'}
    if($txt -match 'SALA DE')                                 {return 'SALA'}
    if($txt -match 'ESTAR|ESPERA|RECEPCI|MESA DE')            {return 'ESPERA'}
    if($txt -match 'DIRECCI|TESORERIA|CONTABILIDAD|PERCEPTORIA|SECRETAR|VICEDECANATO|DECANATO|MECIP|UOC|CONSEJO|AUDITORIA|POSGRADO|COORDINACI|BIENESTAR|TALENTO') {return 'OFICINA'}
    return $null
}

$path = Join-Path $PSScriptRoot 'rooms.json'
$rooms = Get-Content $path -Raw | ConvertFrom-Json
$existing = @{}
foreach ($r in $rooms) { $existing["$($r.floor)|$($r.name)"] = $true }
$nextId = ($rooms | ForEach-Object { [int]$_.id } | Sort-Object | Select-Object -Last 1) + 1

$resp = Send-Cmd 'query_entities' @{ entityType='MText'; limit=500 }
$added = 0
foreach ($m in $resp.entities) {
    $clean = Clean $m.text
    if (-not $clean) { continue }
    $cls = Classify $clean
    if (-not $cls) { continue }
    if ($m.x -lt 1920 -or $m.x -gt 2050 -or $m.y -lt 870 -or $m.y -gt 985) { continue }
    $f = Floor $m.x $m.y
    if ($f -ne $Floor) { continue }
    $key = "$f|$clean"
    if ($existing.ContainsKey($key)) { continue }
    $newRoom = [pscustomobject]@{
        id = $nextId
        floor = $f
        type = $cls
        name = $clean
        cx = [math]::Round([double]$m.x, 2)
        cy = [math]::Round([double]$m.y, 2)
        bounds = $null
        door = $null
        notes = ''
    }
    $rooms = @($rooms) + $newRoom
    $existing[$key] = $true
    Write-Host ("  + [{0,3}] {1,-12} {2}" -f $nextId, $cls, $clean) -ForegroundColor Green
    $added++
    $nextId++
}

if ($added -eq 0) {
    Write-Host "Sin cambios. Todas las habitaciones ya están en rooms.json" -ForegroundColor Gray
} else {
    $rooms | ConvertTo-Json -Depth 8 | Set-Content $path -Encoding UTF8
    Write-Host "rooms.json actualizado (+$added filas)" -ForegroundColor Cyan
}
