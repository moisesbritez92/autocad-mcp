# Electrical refinement: re-positions blocks for rooms that have bounds defined in rooms.json
# - Erases existing E-* BlockReferences inside each room's bounds
# - Re-inserts luminaries on a ceiling grid and outlets hugging the walls
# Rooms with bounds == null are left untouched.

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Url   = 'http://localhost:12345/'
$Token = 'default-secret-token'
$Headers = @{ Authorization = "Bearer $Token" }
$BlocksDir = 'c:\Users\moise\Documents\010_MCP_CAD\blocks\electrical'
$RoomsFile = 'c:\Users\moise\Documents\010_MCP_CAD\scripts\rooms.json'

# ── Block paths ───────────────────────────────────────────────
$B_LIGHT_60  = "$BlocksDir\luminaria_led_60x60_ceil.dwg"
$B_LIGHT_AD  = "$BlocksDir\luminaria_led_adosar_varios_modelos.dwg"
$B_LIGHT_CL  = "$BlocksDir\Luminaria_LED_sobre_cielo_razo.dwg"
$B_OUT_GEN   = "$BlocksDir\toma_corriente_shucko_general.dwg"
$B_OUT_MED   = "$BlocksDir\toma_corriente_tierra_media_altura.dwg"
$B_OUT_BAJ   = "$BlocksDir\toma_corriente_tierra_baja_altura.dwg"
$B_OUT_AC    = "$BlocksDir\toma_corriente_aire_acondicionado.dwg"
$B_OUT_EMG   = "$BlocksDir\toma_corriente_luz_de_emergencia.dwg"
$B_SWITCH    = "$BlocksDir\1_llave_placa.dwg"
$B_ENTRY_SW  = "$BlocksDir\llave_1_toma_corriente_tierra.dwg"  # combo llave+toma para entrada
$B_AC        = "$BlocksDir\aire_acondicionado_60kbtu_cassette.dwg"
$B_SENSOR    = "$BlocksDir\sensor_proximidad.dwg"  # detector de presencia para halls

# Layers used (must already exist)
$ELayers = @('E-ILUMINACION','E-TOMACORRIENTES','E-TABLEROS','E-CONDUCTORES','E-ESPECIAL','E-TIERRA','E-EMERGENCIA','E-TEXTO')

# Floor centers (used to pick "door corner" — corner closest to corridor/core)
$FloorCenter = @{
    'PB' = @{ x = 1944.0; y = 873.0 }
    'P1' = @{ x = 1943.0; y = 917.0 }
    'P2' = @{ x = 1983.0; y = 873.0 }
    'P3' = @{ x = 1983.0; y = 917.0 }
    'AZ' = @{ x = 2024.0; y = 898.0 }
}

# Inset (m) from inner face of the wall.
# Outlet blocks have their INSERTION POINT on the back face — the body extends
# inwards via the rotation. So insertion point sits exactly ON the wall line.
$INSET = 0.0

# ── HTTP helper ──────────────────────────────────────────────
function Send-Cmd($cmd, $params) {
    $body = @{ command = $cmd; args = $params } | ConvertTo-Json -Depth 8 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    $r = Invoke-WebRequest -Uri $Url -Method POST -Headers $Headers -Body $bytes `
        -ContentType 'application/json; charset=utf-8' -SkipHttpErrorCheck
    $text = [System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
    if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode): $text" }
    return ($text | ConvertFrom-Json)
}
function Set-Layer($name)  { Send-Cmd 'set_current_layer' @{ name = $name } | Out-Null }
function Insert-Block($path, $x, $y, $rot = 0, $scale = 1.0) {
    $name = [System.IO.Path]::GetFileNameWithoutExtension($path)
    Send-Cmd 'insert_block' @{
        blockName = $name; blockPath = $path
        x = [double]$x; y = [double]$y; scale = [double]$scale; rotation = [double]$rot
    } | Out-Null
}

# ── Erase electrical blocks inside a room's bounds ─────────────
function Clear-RoomBlocks($b) {
    $resp = Send-Cmd 'query_entities' @{ entityType = 'BlockReference'; limit = 5000 }
    $handles = @()
    foreach ($e in $resp.entities) {
        if ($e.layer -notmatch '^E-') { continue }
        if ($e.x -lt $b.xmin -or $e.x -gt $b.xmax) { continue }
        if ($e.y -lt $b.ymin -or $e.y -gt $b.ymax) { continue }
        $handles += $e.handle
    }
    if ($handles.Count -gt 0) {
        Send-Cmd 'erase_entities' @{ handles = $handles } | Out-Null
    }
    return $handles.Count
}

# ── Geometric helpers ─────────────────────────────────────────
function Get-DoorCorner($b, $floor) {
    $fc = $FloorCenter[$floor]
    $corners = @(
        @{ name='BL'; x=$b.xmin; y=$b.ymin }
        @{ name='BR'; x=$b.xmax; y=$b.ymin }
        @{ name='TL'; x=$b.xmin; y=$b.ymax }
        @{ name='TR'; x=$b.xmax; y=$b.ymax }
    )
    $best = $corners[0]; $bestD = [double]::MaxValue
    foreach ($c in $corners) {
        $d = [math]::Sqrt(($c.x-$fc.x)*($c.x-$fc.x) + ($c.y-$fc.y)*($c.y-$fc.y))
        if ($d -lt $bestD) { $bestD = $d; $best = $c }
    }
    return $best
}

# Place a luminaire grid covering the ceiling.
# Lighting rule: distance-to-wall = (1/2) * distance-between-luminaries
#   With N lights along axis of length L: spacing s = L/N, edge offset = s/2
#   Position i (1..N) = (i - 0.5) * L / N
function Get-LightGrid($b, $targetSpacing = 2.5) {
    $W = $b.xmax - $b.xmin
    $H = $b.ymax - $b.ymin
    $nx = [math]::Max(1, [math]::Round($W / $targetSpacing))
    $ny = [math]::Max(1, [math]::Round($H / $targetSpacing))
    $sx = $W / $nx
    $sy = $H / $ny
    $pts = @()
    for ($i = 1; $i -le $nx; $i++) {
        for ($j = 1; $j -le $ny; $j++) {
            $pts += @{ x = $b.xmin + ($i - 0.5)*$sx; y = $b.ymin + ($j - 0.5)*$sy }
        }
    }
    return ,$pts
}

# Outlet/llave_placa block default orientation: head points -Y (down) in the source DWG.
# Rotation so the "head" points INTO the room (verified empirically):
#   B (bottom):180   T (top):0   L (left):90   R (right):270
function Get-WallRot($wall) {
    switch ($wall) { 'B'{180} 'T'{0} 'L'{90} 'R'{270} default {0} }
}
# Combo block `llave_1_toma_corriente_tierra` has OPPOSITE native orientation (+Y).
# So all rotations are mirrored 180°:
#   B:0   T:180   L:270   R:90
function Get-WallRotCombo($wall) {
    switch ($wall) { 'B'{0} 'T'{180} 'L'{270} 'R'{90} default {0} }
}

# Distribute N points along a wall segment (excluding corners) hugging the wall at INSET inside.
# Returns objects with {x,y,wall,rot}
function Get-WallPoints($b, $wall, $n) {
    if ($n -le 0) { return @() }
    $pts = @()
    $rot = Get-WallRot $wall
    switch ($wall) {
        'B' { $y = $b.ymin + $INSET; for ($i=1; $i -le $n; $i++) { $t = $i/($n+1); $pts += @{ x=$b.xmin + $t*($b.xmax-$b.xmin); y=$y; wall=$wall; rot=$rot } } }
        'T' { $y = $b.ymax - $INSET; for ($i=1; $i -le $n; $i++) { $t = $i/($n+1); $pts += @{ x=$b.xmin + $t*($b.xmax-$b.xmin); y=$y; wall=$wall; rot=$rot } } }
        'L' { $x = $b.xmin + $INSET; for ($i=1; $i -le $n; $i++) { $t = $i/($n+1); $pts += @{ x=$x; y=$b.ymin + $t*($b.ymax-$b.ymin); wall=$wall; rot=$rot } } }
        'R' { $x = $b.xmax - $INSET; for ($i=1; $i -le $n; $i++) { $t = $i/($n+1); $pts += @{ x=$x; y=$b.ymin + $t*($b.ymax-$b.ymin); wall=$wall; rot=$rot } } }
    }
    return ,$pts
}

# Single point along a wall at parameter t (0..1)
function Get-WallPoint($b, $wall, $t) {
    $rot = Get-WallRot $wall
    switch ($wall) {
        'B' { return @{ x=$b.xmin + $t*($b.xmax-$b.xmin); y=$b.ymin + $INSET; wall=$wall; rot=$rot } }
        'T' { return @{ x=$b.xmin + $t*($b.xmax-$b.xmin); y=$b.ymax - $INSET; wall=$wall; rot=$rot } }
        'L' { return @{ x=$b.xmin + $INSET; y=$b.ymin + $t*($b.ymax-$b.ymin); wall=$wall; rot=$rot } }
        'R' { return @{ x=$b.xmax - $INSET; y=$b.ymin + $t*($b.ymax-$b.ymin); wall=$wall; rot=$rot } }
    }
}

# ── Plan per room type ─────────────────────────────────────────
# Entry switch (combo llave + toma): placed on the door wall AT the door position.
# room.door = { wall: 'T'|'B'|'L'|'R'; pos: 0..1 }  (optional)
# Fallback: closest corner to floor center -> vertical wall at that corner, near corner.
function Get-EntrySwitchPoint($b, $room, $floor) {
    if ($room.PSObject.Properties.Match('door').Count -gt 0 -and $room.door) {
        $w = $room.door.wall
        $t = if ($room.door.PSObject.Properties.Match('pos').Count -gt 0 -and $null -ne $room.door.pos) { [double]$room.door.pos } else { 0.5 }
        $p = Get-WallPoint $b $w $t
        return @{ x=$p.x; y=$p.y; wall=$w; rot=(Get-WallRotCombo $w); doorWall=$w }
    }
    $door = Get-DoorCorner $b $floor
    $vWall = if ($door.x -eq $b.xmin) { 'L' } else { 'R' }
    $sy = if ($door.y -eq $b.ymin) { $b.ymin + 0.30 } else { $b.ymax - 0.30 }
    $sx = if ($vWall -eq 'L') { $b.xmin } else { $b.xmax }
    $hWall = if ($door.y -eq $b.ymin) { 'B' } else { 'T' }
    return @{ x=$sx; y=$sy; wall=$vWall; rot=(Get-WallRotCombo $vWall); doorWall=$hWall }
}

# Returns the wall to skip when distributing perimeter outlets (the door wall).
function Get-DoorWall($b, $room, $floor) {
    if ($room.PSObject.Properties.Match('door').Count -gt 0 -and $room.door) { return $room.door.wall }
    $door = Get-DoorCorner $b $floor
    if ($door.y -eq $b.ymin) { return 'B' } else { return 'T' }
}

function Plan-Office($b, $room, $floor) {
    $switch = Get-EntrySwitchPoint $b $room $floor
    $doorWall = Get-DoorWall $b $room $floor

    # Luminaries in grid (target ~2.5 m spacing)
    $lights = Get-LightGrid $b 2.5

    $w = $b.xmax - $b.xmin; $h = $b.ymax - $b.ymin
    $allWalls = @('B','T','L','R')
    $outletWalls = $allWalls | Where-Object { $_ -ne $doorWall }

    $outlets = @()
    foreach ($wl in $outletWalls) { $outlets += Get-WallPoint $b $wl 0.5 }

    # Extra outlets on the longest non-door wall if room is large
    if (($w*$h) -gt 12) {
        $longWall = if ($w -ge $h) { @('B','T') | Where-Object { $_ -ne $doorWall } | Select-Object -First 1 } `
                    else            { @('L','R') | Where-Object { $_ -ne $doorWall } | Select-Object -First 1 }
        if ($longWall) {
            $outlets += Get-WallPoint $b $longWall 0.25
            $outlets += Get-WallPoint $b $longWall 0.75
        }
    }

    # Data outlet: opposite wall to door, 0.3 along
    $dataWall = switch ($doorWall) { 'B'{'T'} 'T'{'B'} 'L'{'R'} 'R'{'L'} }
    $data = Get-WallPoint $b $dataWall 0.3

    # AC outlet: opposite of door if door is top, else top
    $acWall = if ($doorWall -eq 'T') { 'B' } else { 'T' }
    $ac = Get-WallPoint $b $acWall 0.5

    return @{
        switch  = $switch
        lights  = $lights
        outlets = $outlets
        data    = $data
        ac      = $ac
    }
}

function Plan-Bano($b, $room, $floor) {
    $switch = Get-EntrySwitchPoint $b $room $floor
    $doorWall = Get-DoorWall $b $room $floor
    $cx = ($b.xmin + $b.xmax) / 2
    $cy = ($b.ymin + $b.ymax) / 2
    $oppWall = switch ($doorWall) { 'B'{'T'} 'T'{'B'} 'L'{'R'} 'R'{'L'} }
    $outlet = Get-WallPoint $b $oppWall 0.5
    return @{
        switch  = $switch
        lights  = ,@{ x=$cx; y=$cy }
        outlets = @($outlet)
    }
}

function Plan-Sala($b, $room, $floor) {
    $p = Plan-Office $b $room $floor
    $w = $b.xmax-$b.xmin; $h=$b.ymax-$b.ymin
    if (($w*$h) -gt 25) { $p.lights = Get-LightGrid $b 2.0 }
    return $p
}

function Plan-Sistema($b, $room, $floor) {
    $switch = Get-EntrySwitchPoint $b $room $floor
    $doorWall = Get-DoorWall $b $room $floor
    $lights = Get-LightGrid $b 2.0
    $oppWall = switch ($doorWall) { 'B'{'T'} 'T'{'B'} 'L'{'R'} 'R'{'L'} }
    $ups = Get-WallPoints $b $oppWall 3
    # AC on a perpendicular wall
    $acWall = if ($doorWall -in @('B','T')) { 'R' } else { 'T' }
    $ac = Get-WallPoint $b $acWall 0.5
    $emerg = Get-WallPoint $b $doorWall 0.5
    return @{
        switch = $switch
        lights = $lights
        ups    = $ups
        ac     = $ac
        emerg  = $emerg
    }
}

function Plan-Generic($b, $room, $floor) {
    return Plan-Office $b $room $floor
}

# ── Insert helpers per fixture type ────────────────────────────
function Place-Lights($pts, $blkPath) {
    if (-not $pts) { return 0 }
    Set-Layer 'E-ILUMINACION'
    foreach ($p in $pts) { Insert-Block $blkPath $p.x $p.y }
    return $pts.Count
}
function Place-Outlets($pts, $blkPath, $layer = 'E-TOMACORRIENTES') {
    if (-not $pts) { return 0 }
    Set-Layer $layer
    foreach ($p in $pts) {
        $rot = if ($p.ContainsKey('rot')) { $p.rot } else { 0 }
        Insert-Block $blkPath $p.x $p.y $rot
    }
    return $pts.Count
}

# ── Main loop ─────────────────────────────────────────────────
$rooms = Get-Content $RoomsFile -Raw -Encoding UTF8 | ConvertFrom-Json
$rooms = $rooms | Where-Object { $_.bounds }
Write-Host "[INFO] Rooms with bounds: $($rooms.Count)" -ForegroundColor Cyan

$totalErased = 0; $totalPlaced = 0
foreach ($r in $rooms) {
    $b = $r.bounds
    Write-Host "`n>>> [$($r.id)] $($r.floor) $($r.type) — $($r.name)" -ForegroundColor Yellow
    Write-Host ("    bounds: ({0},{1}) → ({2},{3})  W={4:N2}  H={5:N2}  A={6:N2}m²" -f `
        $b.xmin,$b.ymin,$b.xmax,$b.ymax, ($b.xmax-$b.xmin), ($b.ymax-$b.ymin), (($b.xmax-$b.xmin)*($b.ymax-$b.ymin)))

    $erased = Clear-RoomBlocks $b
    Write-Host "    [erase] $erased existing E-* blocks" -ForegroundColor DarkGray
    $totalErased += $erased

    $count = 0
    switch ($r.type) {
        'OFICINA' {
            $p = Plan-Office $b $r $r.floor
            $count += Place-Lights $p.lights $B_LIGHT_60
            $count += Place-Outlets $p.outlets $B_OUT_GEN
            $count += Place-Outlets @($p.data) $B_OUT_BAJ
            $count += Place-Outlets @($p.ac) $B_OUT_AC
            Set-Layer 'E-TOMACORRIENTES'
            Insert-Block $B_ENTRY_SW $p.switch.x $p.switch.y $p.switch.rot; $count++
        }
        'SALA' {
            $p = Plan-Sala $b $r $r.floor
            $count += Place-Lights $p.lights $B_LIGHT_60
            $count += Place-Outlets $p.outlets $B_OUT_GEN
            $count += Place-Outlets @($p.data) $B_OUT_BAJ
            $count += Place-Outlets @($p.ac) $B_OUT_AC
            Set-Layer 'E-TOMACORRIENTES'
            Insert-Block $B_ENTRY_SW $p.switch.x $p.switch.y $p.switch.rot; $count++
        }
        'BANO' {
            $p = Plan-Bano $b $r $r.floor
            $count += Place-Lights $p.lights $B_LIGHT_CL
            $count += Place-Outlets $p.outlets $B_OUT_MED
            Set-Layer 'E-ILUMINACION'
            Insert-Block $B_SWITCH $p.switch.x $p.switch.y $p.switch.rot; $count++
        }
        'SISTEMA' {
            $p = Plan-Sistema $b $r $r.floor
            $count += Place-Lights $p.lights $B_LIGHT_60
            $count += Place-Outlets $p.ups $B_OUT_GEN 'E-ESPECIAL'
            $count += Place-Outlets @($p.ac) $B_OUT_AC
            $count += Place-Outlets @($p.emerg) $B_OUT_EMG 'E-EMERGENCIA'
            Set-Layer 'E-TOMACORRIENTES'
            Insert-Block $B_ENTRY_SW $p.switch.x $p.switch.y $p.switch.rot; $count++
        }
        'ESPERA' {
            $p = Plan-Office $b $r $r.floor
            $count += Place-Lights $p.lights $B_LIGHT_60
            $count += Place-Outlets $p.outlets $B_OUT_GEN
            $count += Place-Outlets @((Get-WallPoint $b 'T' 0.5)) $B_OUT_EMG 'E-EMERGENCIA'
            Set-Layer 'E-TOMACORRIENTES'
            Insert-Block $B_ENTRY_SW $p.switch.x $p.switch.y $p.switch.rot; $count++
        }
        'BOVEDA' {
            $cx = ($b.xmin + $b.xmax)/2; $cy = ($b.ymin + $b.ymax)/2
            Set-Layer 'E-ILUMINACION'
            Insert-Block $B_LIGHT_CL $cx $cy; $count++
            Set-Layer 'E-EMERGENCIA'
            $emp = Get-WallPoint $b 'T' 0.5
            Insert-Block $B_OUT_EMG $emp.x $emp.y $emp.rot; $count++
        }
        'SALUD' {
            $p = Plan-Office $b $r $r.floor
            $count += Place-Lights $p.lights $B_LIGHT_60
            $count += Place-Outlets $p.outlets $B_OUT_GEN
            $count += Place-Outlets @($p.ac) $B_OUT_AC
            Set-Layer 'E-TOMACORRIENTES'
            Insert-Block $B_ENTRY_SW $p.switch.x $p.switch.y $p.switch.rot; $count++
        }
        'SERVICIO' {
            $sw = Get-EntrySwitchPoint $b $r $r.floor
            $cx = ($b.xmin + $b.xmax)/2; $cy = ($b.ymin + $b.ymax)/2
            Set-Layer 'E-ILUMINACION'
            Insert-Block $B_LIGHT_CL $cx $cy; $count++
            Set-Layer 'E-TOMACORRIENTES'
            Insert-Block $B_ENTRY_SW $sw.x $sw.y $sw.rot; $count++
            $op = Get-WallPoint $b 'T' 0.5
            Insert-Block $B_OUT_GEN $op.x $op.y $op.rot; $count++
        }
        'JARDIN' {
            Set-Layer 'E-ILUMINACION'
            $pts = @(
                @{ x=$b.xmin + 0.4; y=$b.ymin + 0.4 }
                @{ x=$b.xmax - 0.4; y=$b.ymin + 0.4 }
                @{ x=$b.xmin + 0.4; y=$b.ymax - 0.4 }
                @{ x=$b.xmax - 0.4; y=$b.ymax - 0.4 }
            )
            foreach ($p in $pts) { Insert-Block $B_LIGHT_AD $p.x $p.y; $count++ }
        }
        'HALL' {
            # Halls: iluminación automática controlada por sensores de proximidad.
            # Densidad de sensores: 1 cada ~6 m a lo largo del eje principal.
            # Luminarias en cielo razo distribuidas con regla d_pared = ½ d_lum (target 2.5 m).
            $w = $b.xmax - $b.xmin; $h = $b.ymax - $b.ymin
            $cx = ($b.xmin + $b.xmax)/2; $cy = ($b.ymin + $b.ymax)/2
            $lights = Get-LightGrid $b 2.5
            Set-Layer 'E-ILUMINACION'
            foreach ($p in $lights) { Insert-Block $B_LIGHT_CL $p.x $p.y; $count++ }

            # Sensores: 1 si la sala es pequeña (<6m), 2-3 a lo largo del eje mayor si es larga
            $maxDim = [math]::Max($w, $h)
            $nSensors = [math]::Max(1, [int][math]::Ceiling($maxDim / 6.0))
            $sensorPts = @()
            if ($w -ge $h) {
                for ($i=1; $i -le $nSensors; $i++) {
                    $sensorPts += @{ x = $b.xmin + ($i / ($nSensors + 1.0)) * $w; y = $cy }
                }
            } else {
                for ($i=1; $i -le $nSensors; $i++) {
                    $sensorPts += @{ x = $cx; y = $b.ymin + ($i / ($nSensors + 1.0)) * $h }
                }
            }
            foreach ($p in $sensorPts) { Insert-Block $B_SENSOR $p.x $p.y; $count++ }

            # 1 toma general en muro corto para mantenimiento
            Set-Layer 'E-TOMACORRIENTES'
            $shortWall = if ($w -ge $h) { 'L' } else { 'B' }
            $op = Get-WallPoint $b $shortWall 0.5
            Insert-Block $B_OUT_GEN $op.x $op.y $op.rot; $count++
            # 1 toma de emergencia en el otro extremo
            Set-Layer 'E-EMERGENCIA'
            $oppShort = switch ($shortWall) { 'L'{'R'} 'R'{'L'} 'T'{'B'} 'B'{'T'} }
            $ep = Get-WallPoint $b $oppShort 0.5
            Insert-Block $B_OUT_EMG $ep.x $ep.y $ep.rot; $count++
        }
        'CIRCULACION' {
            # Elevador / hueco de escalera: 1 luminaria + 1 emergencia
            $cx = ($b.xmin + $b.xmax)/2; $cy = ($b.ymin + $b.ymax)/2
            Set-Layer 'E-ILUMINACION'
            Insert-Block $B_LIGHT_CL $cx $cy; $count++
            Set-Layer 'E-EMERGENCIA'
            $ep = Get-WallPoint $b 'T' 0.5
            Insert-Block $B_OUT_EMG $ep.x $ep.y $ep.rot; $count++
        }
        default {
            Write-Host "    [skip] type '$($r.type)' has no plan" -ForegroundColor Red
        }
    }
    Write-Host "    [place] $count blocks" -ForegroundColor Green
    $totalPlaced += $count
}

Write-Host "`n[OK] Erased $totalErased, placed $totalPlaced blocks across $($rooms.Count) rooms." -ForegroundColor Green
Write-Host "[ACTION] Pulsa Ctrl+S en AutoCAD para guardar." -ForegroundColor Yellow
