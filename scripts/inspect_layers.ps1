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

# --- Inventario de capas con conteo de líneas, mtexts y blocks ---
$layers = Send-Cmd 'get_layers' @{}
$lyrCounts = @{}
foreach ($l in $layers.layers) { $lyrCounts[$l.name] = @{ Line=0; MText=0; Block=0; Other=0 } }

foreach ($et in @('Line','MText','BlockReference','Polyline')) {
    $r = Send-Cmd 'query_entities' @{ entityType=$et; limit=20000 }
    foreach ($e in $r.entities) {
        $ly = $e.layer
        if (-not $lyrCounts.ContainsKey($ly)) { $lyrCounts[$ly] = @{ Line=0; MText=0; Block=0; Other=0 } }
        switch ($et) {
            'Line'           { $lyrCounts[$ly].Line++ }
            'Polyline'       { $lyrCounts[$ly].Line++ }
            'MText'          { $lyrCounts[$ly].MText++ }
            'BlockReference' { $lyrCounts[$ly].Block++ }
            default          { $lyrCounts[$ly].Other++ }
        }
    }
}

"{0,-30} {1,8} {2,8} {3,8}" -f 'LAYER','LINES','MTEXT','BLOCKS'
"{0,-30} {1,8} {2,8} {3,8}" -f ('-'*30),'-----','-----','------'
$lyrCounts.GetEnumerator() | Sort-Object { -($_.Value.Line + $_.Value.Block + $_.Value.MText) } | ForEach-Object {
    $v = $_.Value
    if (($v.Line + $v.Block + $v.MText) -gt 0) {
        "{0,-30} {1,8} {2,8} {3,8}" -f $_.Key, $v.Line, $v.MText, $v.Block
    }
}
