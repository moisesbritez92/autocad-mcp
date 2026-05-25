$h=@{Authorization='Bearer default-secret-token'}
$rooms = Get-Content (Join-Path $PSScriptRoot 'rooms.json') -Raw | ConvertFrom-Json

function Send($cmd, $params) {
    $b=@{command=$cmd;args=$params}|ConvertTo-Json -Depth 8 -Compress
    Invoke-RestMethod http://localhost:12345/ -Method POST -Headers $h -Body $b -ContentType 'application/json'
}

# Crear capa DEBUG-BOUNDS
try { Send 'create_layer' @{ name='DEBUG-BOUNDS'; color=6 } | Out-Null } catch {}
try { Send 'set_active_layer' @{ name='DEBUG-BOUNDS' } | Out-Null } catch {}

$targets = $rooms | Where-Object { $_.floor -eq 'P1' -and $_.bounds -and ($_.type -eq 'HALL' -or $_.type -eq 'CIRCULACION') }
foreach ($r in $targets) {
    $b = $r.bounds
    Send 'create_polyline' @{
        points = @(
            @{ x=$b.xmin; y=$b.ymin },
            @{ x=$b.xmax; y=$b.ymin },
            @{ x=$b.xmax; y=$b.ymax },
            @{ x=$b.xmin; y=$b.ymax }
        )
        closed = $true
    } | Out-Null
    "[{0,3}] {1,-12} bbox dibujado" -f $r.id, $r.name
}
"Listo. Mira la capa DEBUG-BOUNDS (color magenta) en AutoCAD."
