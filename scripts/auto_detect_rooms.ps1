param(
    [string]$Floor = 'P1',
    [string[]]$WallLayers = @('Muros','Estructura','Pilares','Interior - Mobiliario'),
    [double]$WallTol = 0.05,
    [double]$MaxRoomSize = 12.0,
    [double]$DoorAttachDist = 0.30,
    [switch]$Force,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Url   = 'http://localhost:12345/'
$Token = 'default-secret-token'
$Headers = @{ Authorization = "Bearer $Token" }

function Send-Cmd($cmd, $params) {
    $body = @{ command = $cmd; args = $params } | ConvertTo-Json -Depth 8 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    $r = Invoke-WebRequest -Uri $Url -Method POST -Headers $Headers -Body $bytes `
        -ContentType 'application/json; charset=utf-8' -SkipHttpErrorCheck
    $text = [System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
    if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode): $text" }
    return ($text | ConvertFrom-Json)
}

$roomsPath = Join-Path $PSScriptRoot 'rooms.json'
$rooms = Get-Content $roomsPath -Raw | ConvertFrom-Json

# 1) Traer muros (Lines + Polylines en capas configuradas)
Write-Host "[1/3] Cargando muros desde capas: $($WallLayers -join ', ')..." -ForegroundColor Cyan
$segments = New-Object System.Collections.Generic.List[object]
$lineCount = 0; $plyCount = 0
foreach ($lyr in $WallLayers) {
    $wallResp = Send-Cmd 'query_entities' @{ entityType='Line'; layer=$lyr; limit=20000 }
    $plyResp  = Send-Cmd 'query_entities' @{ entityType='Polyline'; layer=$lyr; limit=5000 }
    $lineCount += $wallResp.entities.Count
    $plyCount  += $plyResp.entities.Count
    foreach ($w in $wallResp.entities) {
        $segments.Add([pscustomobject]@{ startX=$w.startX; startY=$w.startY; endX=$w.endX; endY=$w.endY })
    }
    foreach ($p in $plyResp.entities) {
        $vs = $p.vertices
        if (-not $vs -or $vs.Count -lt 2) { continue }
        for ($i=0; $i -lt $vs.Count-1; $i++) {
            $segments.Add([pscustomobject]@{ startX=$vs[$i].x; startY=$vs[$i].y; endX=$vs[$i+1].x; endY=$vs[$i+1].y })
        }
        if ($p.closed -and $vs.Count -ge 2) {
            $segments.Add([pscustomobject]@{ startX=$vs[-1].x; startY=$vs[-1].y; endX=$vs[0].x; endY=$vs[0].y })
        }
    }
}
Write-Host "      $lineCount líneas + $plyCount polilíneas → $($segments.Count) segmentos" -ForegroundColor Gray

# Pre-clasificar muros como verticales u horizontales y AGREGAR por coordenada
$vertRaw = @{}  # key = x rounded to 0.02 ; value = list of [y1,y2]
$horzRaw = @{}
foreach ($w in $segments) {
    $dx = [math]::Abs($w.endX - $w.startX)
    $dy = [math]::Abs($w.endY - $w.startY)
    if ($dx -le $WallTol -and $dy -gt $WallTol) {
        $x = [math]::Round((($w.startX + $w.endX)/2), 2)
        if (-not $vertRaw.ContainsKey($x)) { $vertRaw[$x] = @() }
        $vertRaw[$x] += ,@([math]::Min($w.startY,$w.endY), [math]::Max($w.startY,$w.endY))
    } elseif ($dy -le $WallTol -and $dx -gt $WallTol) {
        $y = [math]::Round((($w.startY + $w.endY)/2), 2)
        if (-not $horzRaw.ContainsKey($y)) { $horzRaw[$y] = @() }
        $horzRaw[$y] += ,@([math]::Min($w.startX,$w.endX), [math]::Max($w.startX,$w.endX))
    }
}
# Fusionar intervalos solapados o casi contiguos.
# gap = ancho máximo de hueco (puerta pequeña) que se considera parte del muro
function Merge-Intervals($lst, $gap = 0.6) {
    $sorted = $lst | Sort-Object { $_[0] }
    $merged = @()
    foreach ($iv in $sorted) {
        if ($merged.Count -eq 0) { $merged += ,@($iv[0],$iv[1]); continue }
        $last = $merged[-1]
        if ($iv[0] -le $last[1] + $gap) {
            $last[1] = [math]::Max($last[1], $iv[1])
            $merged[-1] = $last
        } else {
            $merged += ,@($iv[0],$iv[1])
        }
    }
    return $merged
}
$vertWalls = New-Object System.Collections.Generic.List[object]
foreach ($k in $vertRaw.Keys) {
    foreach ($iv in (Merge-Intervals $vertRaw[$k])) {
        $vertWalls.Add([pscustomobject]@{ x=$k; y1=$iv[0]; y2=$iv[1] })
    }
}
$horzWalls = New-Object System.Collections.Generic.List[object]
foreach ($k in $horzRaw.Keys) {
    foreach ($iv in (Merge-Intervals $horzRaw[$k])) {
        $horzWalls.Add([pscustomobject]@{ y=$k; x1=$iv[0]; x2=$iv[1] })
    }
}
Write-Host "      Verticales: $($vertWalls.Count)  Horizontales: $($horzWalls.Count) (agregados/fusionados)" -ForegroundColor Gray

# 2) Traer bloques de puerta (capa "Puertas")
Write-Host "[2/3] Cargando puertas..." -ForegroundColor Cyan
$doorResp = Send-Cmd 'query_entities' @{ entityType='BlockReference'; layer='Puertas'; limit=2000 }
$doors = $doorResp.entities
Write-Host "      $($doors.Count) bloques de puerta" -ForegroundColor Gray

# ─────────────────────────────────────────────────────────────────────
# Helpers de raycasting (con barrido multi-ray para esquivar puertas)
# Lanza 5 rayos paralelos a $offsets metros del centroide y toma el
# resultado MÁS CERCANO al centroide (más conservador).
# ─────────────────────────────────────────────────────────────────────
$RayOffsets = @(-0.8, -0.4, 0.0, 0.4, 0.8)

function Cast-East($cx, $cy, $maxDist) {
    $best = $null
    foreach ($off in $RayOffsets) {
        $y = $cy + $off
        foreach ($v in $vertWalls) {
            if ($v.x -le $cx) { continue }
            if ($y -lt $v.y1 -or $y -gt $v.y2) { continue }
            $d = $v.x - $cx
            if ($d -gt $maxDist) { continue }
            if (-not $best -or $v.x -lt $best) { $best = $v.x }
        }
    }
    return $best
}
function Cast-West($cx, $cy, $maxDist) {
    $best = $null
    foreach ($off in $RayOffsets) {
        $y = $cy + $off
        foreach ($v in $vertWalls) {
            if ($v.x -ge $cx) { continue }
            if ($y -lt $v.y1 -or $y -gt $v.y2) { continue }
            $d = $cx - $v.x
            if ($d -gt $maxDist) { continue }
            if (-not $best -or $v.x -gt $best) { $best = $v.x }
        }
    }
    return $best
}
function Cast-North($cx, $cy, $maxDist) {
    $best = $null
    foreach ($off in $RayOffsets) {
        $x = $cx + $off
        foreach ($h in $horzWalls) {
            if ($h.y -le $cy) { continue }
            if ($x -lt $h.x1 -or $x -gt $h.x2) { continue }
            $d = $h.y - $cy
            if ($d -gt $maxDist) { continue }
            if (-not $best -or $h.y -lt $best) { $best = $h.y }
        }
    }
    return $best
}
function Cast-South($cx, $cy, $maxDist) {
    $best = $null
    foreach ($off in $RayOffsets) {
        $x = $cx + $off
        foreach ($h in $horzWalls) {
            if ($h.y -ge $cy) { continue }
            if ($x -lt $h.x1 -or $x -gt $h.x2) { continue }
            $d = $cy - $h.y
            if ($d -gt $maxDist) { continue }
            if (-not $best -or $h.y -gt $best) { $best = $h.y }
        }
    }
    return $best
}

# Detecta el muro de la puerta más cercana al perímetro
function Find-Door($b, $doors, $tol) {
    $best = $null
    $bestDist = [double]::PositiveInfinity
    foreach ($d in $doors) {
        # proyección sobre los 4 muros del bbox
        $candidates = @(
            @{ wall='B'; dist=[math]::Abs($d.y - $b.ymin); inside=($d.x -ge $b.xmin -and $d.x -le $b.xmax); pos=(($d.x - $b.xmin)/($b.xmax - $b.xmin)) },
            @{ wall='T'; dist=[math]::Abs($d.y - $b.ymax); inside=($d.x -ge $b.xmin -and $d.x -le $b.xmax); pos=(($d.x - $b.xmin)/($b.xmax - $b.xmin)) },
            @{ wall='L'; dist=[math]::Abs($d.x - $b.xmin); inside=($d.y -ge $b.ymin -and $d.y -le $b.ymax); pos=(($d.y - $b.ymin)/($b.ymax - $b.ymin)) },
            @{ wall='R'; dist=[math]::Abs($d.x - $b.xmax); inside=($d.y -ge $b.ymin -and $d.y -le $b.ymax); pos=(($d.y - $b.ymin)/($b.ymax - $b.ymin)) }
        )
        foreach ($c in $candidates) {
            if (-not $c.inside) { continue }
            if ($c.dist -gt $tol) { continue }
            if ($c.dist -lt $bestDist) {
                $bestDist = $c.dist
                $best = @{ wall = $c.wall; pos = [math]::Round($c.pos, 3) }
            }
        }
    }
    return $best
}

# ─────────────────────────────────────────────────────────────────────
# 3) Recorrer rooms del piso seleccionado
# ─────────────────────────────────────────────────────────────────────
Write-Host "[3/3] Detectando bounds + door para piso $Floor..." -ForegroundColor Cyan

$updated = 0; $detected = 0; $doorFound = 0; $kept = 0; $rejected = 0
foreach ($r in $rooms) {
    if ($r.floor -ne $Floor) { continue }
    $cx = [double]$r.cx; $cy = [double]$r.cy

    # Si ya tiene bounds válidos, conservarlos a menos que -Force
    $hasValidBounds = $false
    if ($r.bounds) {
        $w0 = $r.bounds.xmax - $r.bounds.xmin
        $h0 = $r.bounds.ymax - $r.bounds.ymin
        if ($w0 -ge 1.0 -and $h0 -ge 1.0 -and ($w0*$h0) -le 60) { $hasValidBounds = $true }
    }
    if ($hasValidBounds -and -not $Force) {
        Write-Host ("  [{0,3}] {1,-32} (bounds existentes preservados)" -f $r.id,$r.name) -ForegroundColor DarkCyan
        $kept++
        # Aún intentar door si falta
        if (-not $r.door) {
            $door = Find-Door $r.bounds $doors $DoorAttachDist
            if ($door) { $r.door = $door; $doorFound++ }
        }
        continue
    }

    $xmax = Cast-East  $cx $cy $MaxRoomSize
    $xmin = Cast-West  $cx $cy $MaxRoomSize
    $ymax = Cast-North $cx $cy $MaxRoomSize
    $ymin = Cast-South $cx $cy $MaxRoomSize

    if ($null -eq $xmax -or $null -eq $xmin -or $null -eq $ymax -or $null -eq $ymin) {
        Write-Host ("  [{0,3}] {1,-32} -- INCOMPLETO (E={2} W={3} N={4} S={5})" -f $r.id,$r.name,$xmax,$xmin,$ymax,$ymin) -ForegroundColor Yellow
        continue
    }

    $w = $xmax - $xmin; $h = $ymax - $ymin
    # Sanidad: descarta dimensiones absurdas
    if ($w -lt 1.0 -or $h -lt 1.0) {
        Write-Host ("  [{0,3}] {1,-32} -- RECHAZADO (W={2:F2} H={3:F2} demasiado pequeño)" -f $r.id,$r.name,$w,$h) -ForegroundColor Red
        $rejected++; continue
    }
    if (($w*$h) -gt 60) {
        Write-Host ("  [{0,3}] {1,-32} -- RECHAZADO (W={2:F2} H={3:F2} A={4:F1}m² fusión entre salas)" -f $r.id,$r.name,$w,$h,($w*$h)) -ForegroundColor Red
        $rejected++; continue
    }

    $b = @{
        xmin = [math]::Round($xmin, 4)
        ymin = [math]::Round($ymin, 4)
        xmax = [math]::Round($xmax, 4)
        ymax = [math]::Round($ymax, 4)
    }
    $r.bounds = $b
    $detected++

    # Auto-door
    $door = Find-Door $b $doors $DoorAttachDist
    if ($door) {
        $r.door = $door
        $doorFound++
        Write-Host ("  [{0,3}] {1,-32} W={2:F2} H={3:F2}  door=({4} pos={5:F2})" -f $r.id,$r.name,$w,$h,$door.wall,$door.pos) -ForegroundColor Green
    } else {
        Write-Host ("  [{0,3}] {1,-32} W={2:F2} H={3:F2}  door=(no detectada)" -f $r.id,$r.name,$w,$h) -ForegroundColor DarkGray
    }
    $updated++
}

Write-Host ""
Write-Host "Resumen: $detected nuevos bounds | $kept preservados | $rejected rechazados | $doorFound doors detectados" -ForegroundColor Cyan

if ($DryRun) {
    Write-Host "[DRY-RUN] No se guardó rooms.json" -ForegroundColor Yellow
} else {
    $rooms | ConvertTo-Json -Depth 8 | Set-Content $roomsPath -Encoding UTF8
    Write-Host "rooms.json actualizado" -ForegroundColor Green
}
