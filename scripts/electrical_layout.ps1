# Electrical layout deployment for Bloque Administrativo
# Reads MText labels from current AutoCAD doc, classifies each as a room,
# and inserts lights, outlets, AC outlets, panels via the plugin HTTP API.

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$Url   = 'http://localhost:12345/'
$Token = 'default-secret-token'
$Headers = @{ Authorization = "Bearer $Token" }
$BlocksDir = 'c:\Users\moise\Documents\010_MCP_CAD\blocks\electrical'

function Send-Cmd($cmd, $params) {
    $body = @{ command = $cmd; args = $params } | ConvertTo-Json -Depth 8 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    $r = Invoke-WebRequest -Uri $Url -Method POST -Headers $Headers -Body $bytes `
        -ContentType 'application/json; charset=utf-8' -SkipHttpErrorCheck
    $text = [System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
    if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode): $text" }
    return ($text | ConvertFrom-Json)
}

function Insert-Block($name, $path, $x, $y, $scale = 1.0, $rot = 0) {
    Send-Cmd 'insert_block' @{
        blockName = $name; blockPath = $path
        x = [double]$x; y = [double]$y; scale = [double]$scale; rotation = [double]$rot
    } | Out-Null
}

function Set-Layer($name) { Send-Cmd 'set_current_layer' @{ name = $name } | Out-Null }

# ── Pull all MText with their positions ─────────────────────────
Write-Host "[INFO] Querying MText entities..." -ForegroundColor Cyan
$resp = Send-Cmd 'query_entities' @{ entityType = 'MText'; limit = 500 }
if ($resp.status -ne 'success') { throw "query_entities failed: $($resp | ConvertTo-Json)" }
$mtexts = $resp.entities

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

# Floor classification by Y/X bands (per descripcion-plano.md):
#  PB ~ (1944, 873)   P1 ~ (1943, 917)
#  P2 ~ (1983, 873)   P3 ~ (1983, 917)
#  AZ ~ (2024, 898)
function Get-Floor($x, $y) {
    if ($x -lt 1962) {
        if ($y -lt 905) { return 'PB' } else { return 'P1' }
    } elseif ($x -lt 2005) {
        if ($y -lt 905) { return 'P2' } else { return 'P3' }
    } else {
        return 'AZ'
    }
}

# Classify a room by its label text
function Classify($txt) {
    if ($txt -match 'SS\.HH|MASCULINO|FEMENINO|INCLUSIVO') { return 'BANO' }
    if ($txt -match 'JARD')                                  { return 'JARDIN' }
    if ($txt -match 'SISTEMA')                              { return 'SISTEMA' }
    if ($txt -match 'CAJA FUERTE')                           { return 'BOVEDA' }
    if ($txt -match 'ARCHIVO|FOTOCOPIA|PATRIMONIO')          { return 'SERVICIO' }
    if ($txt -match 'ENFERMER|LACTANCIA')                    { return 'SALUD' }
    if ($txt -match 'SALA DE')                               { return 'SALA' }
    if ($txt -match '\bESTAR\b|ESPERA|RECEPCI|MESA DE')     { return 'ESPERA' }
    if ($txt -match 'DIRECCI|TESORERIA|CONTABILIDAD|PERCEPTORIA|SECRETAR|VICEDECANATO|DECANATO|MECIP|UOC|CONSEJO|AUDITORIA|POSGRADO|COORDINACI|BIENESTAR|TALENTO') { return 'OFICINA' }
    return $null
}

# Build room list
$rooms = @()
foreach ($m in $mtexts) {
    $clean = Clean-Text $m.text
    if (-not $clean) { continue }
    $cls = Classify $clean
    if (-not $cls) { continue }
    if ($m.x -lt 1920 -or $m.x -gt 2050 -or $m.y -lt 870 -or $m.y -gt 985) { continue }
    $rooms += [pscustomobject]@{
        text  = $clean
        type  = $cls
        x     = [double]$m.x
        y     = [double]$m.y
        floor = Get-Floor $m.x $m.y
    }
}
Write-Host "[INFO] Identified $($rooms.Count) rooms" -ForegroundColor Green
$rooms | Group-Object floor,type | Sort-Object Name | ForEach-Object {
    Write-Host ("  {0,-22} {1}" -f $_.Name, $_.Count)
}

# ── Layout templates per room type ──────────────────────────────
# Each template is a list of { layer, blockFile, dx, dy, scale, rot }
# Coordinates are offsets from the room label centre (label sits roughly at
# the room's geometric centre on the architectural drawing).

$T_LIGHT_60   = "$BlocksDir\luminaria_led_60x60_ceil.dwg"
$T_LIGHT_ADOS = "$BlocksDir\luminaria_led_adosar_varios_modelos.dwg"
$T_LIGHT_CIEL = "$BlocksDir\Luminaria_LED_sobre_cielo_razo.dwg"
$T_OUT_GEN    = "$BlocksDir\toma_corriente_shucko_general.dwg"
$T_OUT_TIE_M  = "$BlocksDir\toma_corriente_tierra_media_altura.dwg"
$T_OUT_TIE_B  = "$BlocksDir\toma_corriente_tierra_baja_altura.dwg"
$T_OUT_AC     = "$BlocksDir\toma_corriente_aire_acondicionado.dwg"
$T_OUT_EMERG  = "$BlocksDir\toma_corriente_luz_de_emergencia.dwg"
$T_SWITCH_1   = "$BlocksDir\1_llave_placa.dwg"
$T_PANEL      = "$BlocksDir\caja_conexion_4x4.dwg"        # placeholder for tablero
$T_AC         = "$BlocksDir\aire_acondicionado_60kbtu_cassette.dwg"

function Plan-Office($r) {
    return @(
        # 2 luminarias 60x60 sobre cielo raso
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60;  layer='E-ILUMINACION';     dx=-1.2; dy= 0.6 },
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60;  layer='E-ILUMINACION';     dx= 1.2; dy= 0.6 },
        # llave de luz junto a puerta (asumida sur)
        @{ blk='1_llave_placa';            path=$T_SWITCH_1;  layer='E-ILUMINACION';     dx= 0.0; dy=-1.6 },
        # 3 tomas generales en 3 paredes
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx=-1.6; dy=-1.4 },
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx= 1.6; dy=-1.4 },
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx= 1.6; dy= 1.4 },
        # 1 toma data baja altura (pared opuesta)
        @{ blk='toma_corriente_tierra_baja_altura'; path=$T_OUT_TIE_B; layer='E-TOMACORRIENTES'; dx=-1.6; dy= 1.4 },
        # 1 toma especial AC (alto, cerca techo)
        @{ blk='toma_corriente_aire_acondicionado'; path=$T_OUT_AC;  layer='E-ESPECIAL';      dx= 0.0; dy= 1.6 }
    )
}

function Plan-Bano($r) {
    return @(
        @{ blk='Luminaria_LED_sobre_cielo_razo'; path=$T_LIGHT_CIEL; layer='E-ILUMINACION'; dx=0; dy=0 },
        @{ blk='1_llave_placa';                  path=$T_SWITCH_1;   layer='E-ILUMINACION'; dx=-0.8; dy=-1.0 },
        @{ blk='toma_corriente_tierra_media_altura'; path=$T_OUT_TIE_M; layer='E-TOMACORRIENTES'; dx=0.8; dy=-1.0 }
    )
}

function Plan-Espera($r) {
    return @(
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60;  layer='E-ILUMINACION';     dx=-1.0; dy=0 },
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60;  layer='E-ILUMINACION';     dx= 1.0; dy=0 },
        @{ blk='toma_corriente_luz_de_emergencia'; path=$T_OUT_EMERG; layer='E-EMERGENCIA'; dx=0; dy= 1.5 },
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx=-1.5; dy=-1.5 },
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx= 1.5; dy=-1.5 }
    )
}

function Plan-Sala($r) {
    return @(
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60;  layer='E-ILUMINACION';     dx=-1.5; dy= 0 },
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60;  layer='E-ILUMINACION';     dx= 1.5; dy= 0 },
        @{ blk='1_llave_placa';            path=$T_SWITCH_1;  layer='E-ILUMINACION';     dx= 0.0; dy=-1.6 },
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx=-1.8; dy=-1.4 },
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx= 1.8; dy=-1.4 },
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx= 1.8; dy= 1.4 },
        @{ blk='toma_corriente_tierra_baja_altura'; path=$T_OUT_TIE_B; layer='E-TOMACORRIENTES'; dx=-1.8; dy= 1.4 },
        @{ blk='toma_corriente_aire_acondicionado'; path=$T_OUT_AC; layer='E-ESPECIAL';     dx= 0.0; dy= 1.6 }
    )
}

function Plan-Sistema($r) {
    return @(
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60;  layer='E-ILUMINACION';     dx=-1.0; dy= 0 },
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60;  layer='E-ILUMINACION';     dx= 1.0; dy= 0 },
        @{ blk='1_llave_placa';            path=$T_SWITCH_1;  layer='E-ILUMINACION';     dx= 0.0; dy=-1.4 },
        # Tomas UPS / racks (especial)
        @{ blk='toma_corriente_tierra_baja_altura'; path=$T_OUT_TIE_B; layer='E-ESPECIAL'; dx=-1.4; dy=-1.2 },
        @{ blk='toma_corriente_tierra_baja_altura'; path=$T_OUT_TIE_B; layer='E-ESPECIAL'; dx= 1.4; dy=-1.2 },
        @{ blk='toma_corriente_tierra_baja_altura'; path=$T_OUT_TIE_B; layer='E-ESPECIAL'; dx= 1.4; dy= 1.2 },
        # AC dedicado precision (alto)
        @{ blk='toma_corriente_aire_acondicionado'; path=$T_OUT_AC;   layer='E-ESPECIAL'; dx= 0.0; dy= 1.4 },
        # Luz de emergencia
        @{ blk='toma_corriente_luz_de_emergencia'; path=$T_OUT_EMERG; layer='E-EMERGENCIA'; dx=-1.4; dy= 1.4 }
    )
}

function Plan-Jardin($r) {
    return @(
        @{ blk='Luminaria_LED_sobre_cielo_razo'; path=$T_LIGHT_CIEL; layer='E-ILUMINACION'; dx=-2; dy= 2 },
        @{ blk='Luminaria_LED_sobre_cielo_razo'; path=$T_LIGHT_CIEL; layer='E-ILUMINACION'; dx= 2; dy= 2 },
        @{ blk='Luminaria_LED_sobre_cielo_razo'; path=$T_LIGHT_CIEL; layer='E-ILUMINACION'; dx=-2; dy=-2 },
        @{ blk='Luminaria_LED_sobre_cielo_razo'; path=$T_LIGHT_CIEL; layer='E-ILUMINACION'; dx= 2; dy=-2 }
    )
}

function Plan-Servicio($r) { Plan-Bano $r }
function Plan-Salud($r) {
    return @(
        @{ blk='luminaria_led_60x60_ceil'; path=$T_LIGHT_60; layer='E-ILUMINACION'; dx=0; dy=0 },
        @{ blk='1_llave_placa';            path=$T_SWITCH_1; layer='E-ILUMINACION'; dx=0; dy=-1.6 },
        @{ blk='toma_corriente_tierra_media_altura'; path=$T_OUT_TIE_M; layer='E-TOMACORRIENTES'; dx=-1.5; dy=-1.4 },
        @{ blk='toma_corriente_shucko_general'; path=$T_OUT_GEN; layer='E-TOMACORRIENTES'; dx= 1.5; dy=-1.4 },
        @{ blk='toma_corriente_aire_acondicionado'; path=$T_OUT_AC; layer='E-ESPECIAL'; dx=0; dy= 1.6 }
    )
}
function Plan-Boveda($r) {
    return @(
        @{ blk='Luminaria_LED_sobre_cielo_razo'; path=$T_LIGHT_CIEL; layer='E-ILUMINACION'; dx=0; dy=0 },
        @{ blk='1_llave_placa'; path=$T_SWITCH_1; layer='E-ILUMINACION'; dx=0; dy=-1.0 },
        @{ blk='toma_corriente_luz_de_emergencia'; path=$T_OUT_EMERG; layer='E-EMERGENCIA'; dx=0; dy=1.0 }
    )
}

function Get-Plan($r) {
    switch ($r.type) {
        'OFICINA'  { return Plan-Office  $r }
        'BANO'     { return Plan-Bano    $r }
        'ESPERA'   { return Plan-Espera  $r }
        'SALA'     { return Plan-Sala    $r }
        'SISTEMA'  { return Plan-Sistema $r }
        'JARDIN'   { return Plan-Jardin  $r }
        'SERVICIO' { return Plan-Servicio $r }
        'SALUD'    { return Plan-Salud   $r }
        'BOVEDA'   { return Plan-Boveda  $r }
        default    { return @() }
    }
}

# ── Deploy! ─────────────────────────────────────────────────────
$total = 0
$idx = 0
foreach ($r in $rooms) {
    $idx++
    $plan = Get-Plan $r
    if (-not $plan -or $plan.Count -eq 0) { continue }
    Write-Host ("[{0}/{1}] {2,-3} {3,-9} '{4}' @({5:N1},{6:N1}) -> {7} items" -f `
        $idx, $rooms.Count, $r.floor, $r.type, $r.text, $r.x, $r.y, $plan.Count) -ForegroundColor Yellow
    foreach ($p in $plan) {
        Set-Layer $p.layer
        Insert-Block $p.blk $p.path ($r.x + $p.dx) ($r.y + $p.dy)
        $total++
    }
}

# ── One panel board per floor (placed at hall) ──────────────────
$panels = @(
    @{ floor='PB'; x=1944; y=890 },
    @{ floor='P1'; x=1943; y=934 },
    @{ floor='P2'; x=1983; y=890 },
    @{ floor='P3'; x=1983; y=934 },
    @{ floor='AZ'; x=2025; y=898 }
)
Set-Layer 'E-TABLEROS'
foreach ($pn in $panels) {
    Insert-Block 'caja_conexion_4x4' $T_PANEL $pn.x $pn.y 1.5 0
    $total++
    Write-Host "[PANEL] $($pn.floor) @ ($($pn.x),$($pn.y))" -ForegroundColor Magenta
}

Write-Host "`n[OK] Total inserted: $total" -ForegroundColor Green
try {
    Send-Cmd 'save_drawing' @{ path = 'c:\Users\moise\Documents\002_FCyT_Projects\02_TFG_NS\Bloque Administratvo\Bloque_adm_electrical.dwg' } | Out-Null
    Write-Host "[SAVE] Drawing saved." -ForegroundColor Green
} catch {
    Write-Host "[WARN] Save failed: $_  (use Ctrl+S in AutoCAD)" -ForegroundColor Yellow
}
