$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Url   = 'http://localhost:12345/'
$Token = 'default-secret-token'
$Headers = @{ Authorization = "Bearer $Token" }
$OutFile = 'c:\Users\moise\Documents\010_MCP_CAD\scripts\rooms.json'

function Send-Cmd($cmd, $params) {
    $body = @{ command = $cmd; args = $params } | ConvertTo-Json -Depth 8 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    $r = Invoke-WebRequest -Uri $Url -Method POST -Headers $Headers -Body $bytes `
        -ContentType 'application/json; charset=utf-8' -SkipHttpErrorCheck
    $text = [System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
    if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode): $text" }
    return ($text | ConvertFrom-Json)
}
function Clean-Text($t) {
    if (-not $t) { return '' }
    $s = $t -replace '\\f[^;]*;', '' `
              -replace '\\H[\d\.]+x?;?', '' `
              -creplace '\\P', ' ' `
              -replace '\\[A-Za-z]+\d*;', ' ' `
              -replace '\\[A-Za-z]', '' `
              -replace '[\{\}]', '' `
              -replace '\s+', ' '
    return $s.Trim().ToUpper()
}
function Classify($txt) {
    if ($txt -match 'SS\.HH|MASCULINO|FEMENINO|INCLUSIVO') { return 'BANO' }
    if ($txt -match 'JARD')                                  { return 'JARDIN' }
    if ($txt -match 'SISTEMA')                              { return 'SISTEMA' }
    if ($txt -match 'CAJA FUERTE')                           { return 'BOVEDA' }
    if ($txt -match 'ARCHIVO|FOTOCOPIA|PATRIMONIO')          { return 'SERVICIO' }
    if ($txt -match 'ENFERMER|LACTANCIA')                    { return 'SALUD' }
    if ($txt -match 'SALA DE')                               { return 'SALA' }
    if ($txt -match '\bESTAR\b|ESPERA|RECEPCI|MESA DE')      { return 'ESPERA' }
    if ($txt -match 'DIRECCI|TESORERIA|CONTABILIDAD|PERCEPTORIA|SECRETAR|VICEDECANATO|DECANATO|MECIP|UOC|CONSEJO|AUDITORIA|POSGRADO|COORDINACI|BIENESTAR|TALENTO') { return 'OFICINA' }
    return $null
}
function Get-Floor($x, $y) {
    if ($x -lt 1962) { if ($y -lt 905) { return 'PB' } else { return 'P1' } }
    elseif ($x -lt 2005) { if ($y -lt 905) { return 'P2' } else { return 'P3' } }
    else { return 'AZ' }
}

$resp = Send-Cmd 'query_entities' @{ entityType = 'MText'; limit = 500 }
$rooms = New-Object System.Collections.Generic.List[object]
$id = 1
foreach ($m in $resp.entities) {
    $clean = Clean-Text $m.text
    if (-not $clean) { continue }
    $cls = Classify $clean
    if (-not $cls) { continue }
    if ($m.x -lt 1920 -or $m.x -gt 2050 -or $m.y -lt 870 -or $m.y -gt 985) { continue }
    $floor = Get-Floor $m.x $m.y
    $rooms.Add([pscustomobject]@{
        id     = $id
        floor  = $floor
        type   = $cls
        name   = $clean
        cx     = [math]::Round([double]$m.x, 2)
        cy     = [math]::Round([double]$m.y, 2)
        bounds = $null  # [xmin, ymin, xmax, ymax] -- RELLENAR MANUALMENTE
        door   = $null  # { wall: 'T'|'B'|'L'|'R'; pos: 0..1 } -- opcional, ubicación de la puerta
        notes  = ''
    })
    $id++
}

# Clonar P2 -> P3 para oficinas faltantes (P3 replica P2)
$p2offs = $rooms | Where-Object { $_.floor -eq 'P2' -and $_.type -ne 'BANO' -and $_.type -ne 'JARDIN' }
foreach ($o in $p2offs) {
    # P3 - P2 delta_y observed ~+44 en otra columna; aqu ambos en x≈1980; delta y +44
    $rooms.Add([pscustomobject]@{
        id     = $id
        floor  = 'P3'
        type   = $o.type
        name   = "$($o.name) (P3)"
        cx     = $o.cx
        cy     = [math]::Round($o.cy + 44.0, 2)
        bounds = $null
        door   = $null
        notes  = 'Clonado de P2; ajustar bounds'
    })
    $id++
}

$json = $rooms | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($OutFile, $json, [System.Text.UTF8Encoding]::new($false))
Write-Host "Generado: $OutFile  ($($rooms.Count) habitaciones)" -ForegroundColor Green
Write-Host "Por planta:" -ForegroundColor Cyan
$rooms | Group-Object floor | ForEach-Object { "  $($_.Name): $($_.Count)" }
