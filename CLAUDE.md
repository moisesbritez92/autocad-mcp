# CLAUDE.md

Guía para agentes que trabajan en este repositorio y **auditoría del 5 de diciembre de 2026 (Claude Opus 5.5)**.
Lee también `AGENTS.md` (convenciones del workspace) y `README.md` (uso de las herramientas).

## Qué es

Servidor MCP en TypeScript (`src/`) para AutoCAD 2026, con dos caminos:

| Camino | Dónde | Cómo |
|---|---|---|
| **Plugin en vivo** | `autocad-plugin/` (.NET 8, `HttpServer.cs` + `CommandProcessor.cs`) | `src/autocadClient.ts` hace POST a `http://localhost:12345/` con `{command, args}` y `Authorization: Bearer $MCP_AUTOCAD_TOKEN`. El plugin hace `Post` de cada petición al `SynchronizationContext` del hilo principal (capturado en `Initialize`) y la ejecuta con `LockDocument`. Solo `run_command` con `wait` usa `ExecuteInCommandContextAsync`. |
| **Headless** | `src/accoreconsole.ts` | `export_to_pdf/dxf/image`, `batch_export`, `execute_script_file` y el fallback de `generate_house_plan` generan un `.scr` y lanzan `accoreconsole.exe`. |

El mapeo nombre de herramienta → comando del plugin está en `pluginCommandMap` (`src/index.ts`). El plugin normaliza el nombre (minúsculas, sin `_`). **Los nombres de los parámetros del esquema (`ListTools` en `src/index.ts`) deben coincidir con lo que lee `CommandProcessor.cs`.** Ese desajuste fue el origen del fallo más grave (ver auditoría).

## Comandos

```powershell
npm run build                         # tsc → dist/ (dist/ está versionado: compílalo antes de commitear cambios en src/)
npm test                              # tests TS sin AutoCAD (node:test, src/tests/*.test.ts)
$env:AUTOCAD_IT=1; npm test           # + exportaciones reales con accoreconsole (≈10 s)
npm run test:plugin                   # tests del plugin sin AutoCAD (tests/plugin-math, enlaza PluginMath.cs)
node tests/live/plugin-live.mjs <dwg abierto> <carpeta salida>   # caso UTM de prompt.md con AutoCAD + plugin (BORRA el espacio modelo del dibujo)
node tests/live/layout-live.mjs <dwg abierto, en m> <carpeta salida>  # láminas, viewports a escala y PDF/PNG de la lámina (BORRA el espacio modelo y guarda el dibujo)
node tests/live/survey-live.mjs <dwg abierto, en m> <carpeta salida>  # puntos desde CSV y cuadros de rumbos/coordenadas (BORRA el espacio modelo y guarda el dibujo)
dotnet build autocad-plugin -c Release
pwsh -ExecutionPolicy Bypass -File .\scripts\install-plugin.ps1   # AutoCAD cerrado; instala el bundle
```

- Al compilar el plugin con `dotnet build -o <otra carpeta>` igualmente se reescriben archivos versionados en `autocad-plugin/obj/`. No los commitees: `git checkout -- autocad-plugin/obj/Release`.
- `src/test_*.ts` son scripts manuales contra el plugin, no tests automáticos.

## Convenciones del código

- **Plugin, parámetros**: los obligatorios se leen con `Req(args, "clave", "aliasViejo")` / `ReqString`, que lanzan `ToolArgumentException` → HTTP 400 con mensaje. `GetDouble(args, k, fallback)` es solo para opcionales. Nunca uses 0 como valor por defecto de una coordenada.
- **Lógica pura del plugin** (sin tipos de AutoCAD) va en `autocad-plugin/PluginMath.cs` para poder testearla en `tests/plugin-math`.
- **Respuestas del plugin**: `status` = `success` | `error` | `queued`. `pluginForward` marca `isError` cuando `status == "error"`. Lo que se encola con `SendStringToExecute` responde `queued`, nunca `success`.
- **Cotas**: usar `ResolveDimStyle`, `ApplyDimOverrides` y `DimResult`, que devuelve la geometría de la cota. `DIM_FORMAT_PROPS` en el esquema.
- **Exportaciones**: construir scripts con `buildModelPlotScript` / `buildDxfScript` / `joinScript`. Ejecutar con `runScriptOnCopy` y verificar con `fileSize(...) > 0` antes de informar éxito.
- **Rutas**: los recursos (`scripts/`, `blocks/`, `outputs/`) se resuelven desde `REPO_ROOT`, y los temporales desde `getTempDir()` (`%TEMP%\autocad-mcp`). Nunca desde `process.cwd()`: el cliente MCP lanza el servidor desde su propia carpeta.

## Reglas de accoreconsole (verificadas con AutoCAD 2026, build W.164)

1. En un `.scr` cada **línea** es una entrada. Las entradas con espacios (p. ej. `DWG To PDF.pc3`) van tal cual.
2. **Nombres de archivo entre comillas** (`"C:/out/x.pdf"`); **nombres de papel SIN comillas**. Un papel entre comillas se rechaza, `-PLOT` se cancela y el resto del script se ejecuta como comandos ("Unknown command M"). Se aceptan el nombre canónico (`ISO_A4_(210.00_x_297.00_MM)`) y el visible (`ISO full bleed A3 (420.00 x 297.00 MM)`).
3. **Nunca termines un `.scr` con una línea en blanco.** Enter en `Command:` repite el último comando. Tras un `-PLOT`, accoreconsole se cayó y escribió `<dwg>_recover.dwg` junto al dibujo.
4. Si el script termina con un comando esperando entrada, accoreconsole **espera para siempre** (cerrar stdin no lo evita). Siempre con timeout y `taskkill /T /F`. `exec` con shell solo mataba `cmd.exe`.
5. Secuencia `-PLOT` en **Modelo**: `Y` · `Model` · plotter · papel · [unidades, solo plotters de papel] · orientación · `N` · `E` · `F` · `C` · `Y` · ctb · `Y` · `A` (shade plot) · archivo · `N` (guardar page setup) · `Y`. En Modelo **no** existen "Scale lineweights" ni "Plot stamp".
6. Imágenes: `PNGOUT`/`BMPOUT` no sirven en headless. Usa `-PLOT` con `PublishToWeb PNG.pc3` / `PublishToWeb JPG.pc3`, que no preguntan unidades. Medios en píxeles predefinidos (`FHD (1920.00 x 1080.00 Pixels)`, `QHD …`, `4K UHD …`; lista en `RASTER_MEDIA`). En un medio vertical usa orientación **Portrait**: Landscape rota el dibujo.
7. `DXFOUT`: las versiones son `R12`, `2000` … `2018` (`R2018` → "Invalid option keyword").
8. accoreconsole escribe la salida en UTF-16LE y deja `plot.log` en el cwd. Por eso cada ejecución tiene su propia carpeta temporal como cwd.
9. **accoreconsole necesita `TMP`.** Redirige su stdout a un archivo de `%TMP%`. Sin `TMP` falla con exit 1 y `Can't redirect stdout (file: \accc…)` antes de leer el script. Los clientes MCP lanzan el servidor con el entorno reducido del SDK (pasa `TEMP`, no `TMP`). `consoleEnv()` lo garantiza. Si pruebas el servidor a mano, usa el entorno por defecto del SDK, no `process.env` completo, o este fallo queda oculto.
10. **Layouts en `-PLOT`.** Un nombre con espacios en una línea del `.scr` se corta en el espacio (`<Lamina> not found`) y, si el layout no existe, el resto del script se ejecuta como comandos sueltos. Por eso `buildLayoutPlotScript` usa `(command "_.-PLOT" …)` detrás de `(dictsearch <ACAD_LAYOUT> nombre)`. En accoreconsole **no existe `(layoutlist)`**. Secuencia con la configuración de página del layout: `N` · layout · `""` (page setup) · plotter · archivo · `N` · `Y`. Secuencia detallada: como la de Modelo, pero el área es `L` (Layout), el desfase es `0,0` (no hay `Center`) y se agregan "Scale lineweights", "Plot paper space first" y "Hide paperspace objects". Para imágenes de un layout usa área `E` + `F` + `C`: con `L` + `F`, PublishToWeb dibujó la hoja a ~1 px/mm en una esquina. Si el layout nunca se configuró, el dispositivo por defecto es `<None>` y el papel queda en el valor por defecto de la plantilla (10,61 × 7,16).
11. **Escala en `-PLOT`.** Responde a "Plotted Millimeters=Drawing Units" con `1=<unidades>`: 1:500 en metros es `1=0.5`. Si la ventana no cabe, AutoCAD la **recorta al área imprimible sin avisar**. Solo se nota en `Effective plotting area` (en mm del papel sin rotar), y por eso el servidor lo compara con el tamaño esperado.

## Plugin en vivo: despacho y limitaciones

- **No llames a APIs de AutoCAD desde los hilos HTTP.** Antes se llamaba a `ExecuteInCommandContextAsync` desde el pool sin observar su resultado, y ~30 % de las peticiones se perdían sin respuesta. Ahora `HttpServer.ExecuteOnMainThread` hace `Post` al contexto del hilo principal.
- Si hay un comando activo (`CMDACTIVE` ≠ 0), la petición reintenta cada 200 ms y, pasado `MCP_AUTOCAD_BUSY_WAIT_MS` (20 s, menos que los 30 s del cliente), responde "AutoCAD is busy".
- `run_command` sin `wait` y `undo` están encolados: verifica el resultado. `run_command` con `wait: true` usa `Editor.CommandAsync`, no acepta LISP, y si se acaban las entradas AutoCAD cierra el comando: revisa `lastPrompt`.
- **Layouts** (`create_layout`, `add_viewport`): el espacio papel está en mm y el origen es la esquina inferior izquierda del área imprimible (desfase 0,0). `Layout.Initialize()` crea la ventana gráfica general sin cambiar de pestaña. La orientación se elige con `SheetMath.RotationFor`: el tamaño del papel se guarda sin rotar, así que la rotación 90 intercambia ancho y alto. `CustomScale` = mm de papel por unidad de dibujo (`ScaleMath`).
- **Topografía** (`create_points`, `import_points`, `add_survey_table`): X = Este, Y = Norte, azimut desde el Norte en sentido horario (`SurveyMath`). El archivo de puntos se lee en TS (`src/pointsParser.ts`: detecta el delimitador y la coma decimal, y lee UTF-8, UTF-16 y Windows-1252) y se dibuja con `CreatePoints` en una sola transacción. Estas herramientas crean las capas que falten. **Tablas**: el margen por celda (`Borders.*.Margin`) solo se aplica en vertical. En horizontal sigue el del estilo (1,5 en acadiso, o sea 1,5 m en un dibujo en metros), así que el ancho de columna se calcula con el mayor de los dos, o el texto se parte.
- .NET no descarga ensamblados: para probar un plugin nuevo hay que **reiniciar AutoCAD**. Instala con `install-plugin.ps1` y arranca `acad.exe <dwg> /b <scr>`, donde el `.scr` hace `(command "_.NETLOAD" "<bundle>/Contents/Windows/AutoCAD.MCP.Plugin.dll")`. **No** cargues `autocad-plugin\bin\Release\…`: está versionado y puede ser viejo.

---

## Auditoría — Claude Opus 5.5, 2026-12-05

Alcance: `src/`, `autocad-plugin/`, `scripts/install-plugin.ps1` y los 8 fallos de `prompt.md` (uso real con un terreno UTM 21S en metros). Rama `fix/mcp-real-use-bugs`.

### Estado de verificación

| # | Fallo | Commit | Verificación |
|---|---|---|---|
Todo se verificó **con AutoCAD 2026 abierto** y el plugin nuevo cargado, con `tests/live/plugin-live.mjs` (27/27). El servidor se lanzó como lo hace un cliente MCP: otra carpeta y entorno reducido del SDK.

| # | Fallo | Commits | Verificación en vivo |
|---|---|---|---|
| 1 | `add_angular_dimension` ignoraba sus puntos → cota en (0,0) | `fc5a5c6` | Cotas con el arco hacia adentro: P1 98°30'17", P2 94°25'29", P3 90°36'29", P4 76°27'46" (mostrado igual). También con las claves viejas. Si falta `pt2X`, error 400 y no se crea nada. |
| 2 | `get_drawing_extents` obsoleto | `93e67be` | Queda ~70 × 63 m alrededor del polígono sin ZOOM, y vuelve a ese tamaño tras borrar una línea en (0,0). |
| 3 | `save_drawing` sin path → HTTP 500 | `febb68e`, `bb7b528` | Guarda sobre el archivo abierto (cambia la fecha de modificación) y devuelve la ruta. Actualiza `EXTMIN`/`EXTMAX` antes de guardar. |
| 4 | `export_to_pdf` / `export_to_image` fallaban siempre | `42d5ed0`, `b6bd3b9` | Dos causas: falta de `TMP` en el entorno del cliente MCP (exit 1) y secuencia `-PLOT` incorrecta. PDF A3 (85 KB) y PNG 1920 × 1080 del DWG abierto en AutoCAD; abiertos, con terreno, cotas y tabla completos. |
| 5 | `temp/*.scr` en el cwd del cliente | `42d5ed0`, `120069c` | Sin `temp/` en el cwd del cliente y `%TEMP%\autocad-mcp` vacío al terminar. |
| 6 | Timeouts de 5 s, comandos encolados | `916a8ee`, `60faae7` | La causa principal eran las peticiones perdidas (ver abajo): ahora 0/40 perdidas, media 7 ms. `run_command` con `wait` → `success` y `lastPrompt`; sin `wait` → `queued`. `zoom_extents` síncrono. |
| 7 | Cotas y tablas con tamaños inservibles | `fc5a5c6`, `d38acdc` | Alineada con `precision: 2` y `decimalSeparator: ","` → "76,00". Cotas con texto de 0,8. Tabla de 5 × 3 con `textHeight` 0,8 y `columnWidths` → 32 × 8,5 m (antes ~300 m de alto). `offset` negativo → cota a la derecha de p1→p2. |
| 8 | `get_entity_properties` sin geometría de cotas | `fc5a5c6` | Devuelve tipo, centro, puntos de definición, `arcPoint`, `textPosition` y texto mostrado "98°30'17"". |

### Hallazgos adicionales corregidos

| Severidad | Hallazgo | Corrección |
|---|---|---|
| **Crítica** | ~30 % de las peticiones al plugin se perdían sin respuesta: `ExecuteInCommandContextAsync` se llamaba desde hilos del pool HTTP y no se observaba su resultado. | `Post` al `SynchronizationContext` del hilo principal, con espera si AutoCAD está ocupado (`60faae7`). Verificado: 0/40 perdidas. |
| **Crítica** | accoreconsole fallaba con exit 1 cuando el servidor lo lanzaba un cliente MCP (sin `TMP`). | `consoleEnv()` (`b6bd3b9`). Reproducido y verificado. |
| Alta | `auto_dimension_room`: el esquema manda `minX…maxY` y el plugin leía `x1…y2` → las 4 cotas iban a (0,0). | Lee `minX…` (con `x1…` como alias). Verificado en vivo. |
| Alta | `trim_entity` / `extend_entity` encolaban `TRIM <handle>` (no selecciona nada) y respondían `success`. | Recorte/extensión geométricos reales (`GetSplitCurves`, `IntersectWith`). Verificado en vivo. |
| Alta | `create_block_definition`: ignoraba `entityHandles` (siempre "handles array is required") y desplazaba el bloque −base dos veces (Origin = base y además traslado). | Lee `entityHandles`, Origin = (0,0) y `DeepCloneObjects`. Verificado en vivo: insertado en el punto base. |
| Alta | `export_to_dxf` / `batch_export` dxf enviaban `R2018` → nunca generaban el DXF. | Palabras clave correctas. |
| Alta | Timeouts de `exec` dejaban `accoreconsole.exe` colgado (solo se mataba `cmd.exe`). Rutas interpoladas en la línea de shell. | `spawn` sin shell y `taskkill /T`. |
| Media | Errores del plugin (HTTP 500) llegaban como "Request failed with status code 500", sin el mensaje. | El cliente muestra `{error}`. El plugin usa 400 para errores de argumentos y no expone stack traces. |
| Media | `status: "error"` del plugin no marcaba `isError` en MCP. | Corregido en `pluginForward`. |
| Media | `insert_block` no creaba los atributos de la definición, así que `get/set_block_attribute` no encontraban nada en bloques insertados. | Se crean `AttributeReference`; la respuesta incluye el handle. |
| Media | `delete_layer` borraba capas en uso o la actual, lo que puede corromper el dibujo. | Comprueba con `db.Purge` y `CLAYER`. |
| Media | `scripts/`, `blocks/` y `outputs/` dependían de `process.cwd()`. | `REPO_ROOT`. |
| Media | `generate_house_plan` con plugin decía "Generated" aunque solo estaba encolado. | Informa "encolado". |
| Baja | `purge_drawing` ignoraba `passes` y abortaba todo si un objeto no se podía borrar. | Corregido. |
| Baja | Spline "cerrada" duplicando el primer punto (curva abierta con quiebre); elipse con minor > major lanzaba excepción; cota radial de arco fuera del arco; perímetro de polilínea abierta y de elipse; números leídos con la cultura del sistema. | Corregidos. |

### Pendientes (no corregidos)

| Severidad | Hallazgo | Recomendación |
|---|---|---|
| Alta | **Autoload del bundle**: AutoCAD arranca sin cargar el plugin del bundle que instala `install-plugin.ps1`. Hay que hacer NETLOAD a mano o con `/b`. No se investigó la causa (¿`SECURELOAD`, `TRUSTEDPATHS`, `PackageContents.xml` sin `SeriesMin`?). | Revisar con `APPAUTOLOAD`/`SECURELOAD`. Considerar añadir `SeriesMin="R25.1"` y la ruta del bundle a `TRUSTEDPATHS` en el instalador. |
| Media | Seguridad del puente HTTP: token por defecto `default-secret-token` en el cliente y el plugin, comparación no constante, y `run_command` / `run_lsp_script` ejecutan cualquier comando o LISP. Solo escucha en `localhost`. | Generar un token aleatorio en `install-plugin.ps1`, rechazar el token por defecto y usar `CryptographicOperations.FixedTimeEquals`. |
| Media | `copy_entities` / `mirror_entities` usan `Entity.Clone()`: en bloques con atributos se pierden los atributos. | `db.DeepCloneObjects` como en `create_block_definition`. |
| Media | Mientras un comando espera entrada, las peticiones responden "busy" a los 20 s; no hay forma de cancelarlo desde MCP. | Añadir una herramienta `cancel_command` (`SendStringToExecute("\x03\x03")`). |
| Baja | `autocad-plugin/bin/Release/AutoCAD.MCP.Plugin.dll` está versionado y desactualizado: en la prueba se cargó por error ese DLL viejo. | Dejar de versionar `bin/` y `obj/`. |
| Baja | `generate_house_plan` recarga el LSP generador antes de `extract_context`: regenera la casa entera y vuelve a guardar. Además usa rutas fijas en `outputs/`. | Cargar solo `extract_context.lsp`. |
| Baja | Puerto `12345` fijo en el plugin (el cliente sí lee `AUTOCAD_PLUGIN_URL`). | Leer una variable de entorno. |
| Baja | Higiene del repo: `dist/`, `autocad-plugin/bin` y `obj/` están versionados. `.gitignore` ignora `package.json` (que igual está versionado) y `package-lock.json`, así que las instalaciones no son reproducibles. El script `lint` usa eslint sin dependencia. `.env.example` apunta a AutoCAD 2024. | Dejar de versionar artefactos, versionar `package-lock.json` y quitar o configurar `lint`. |
| Baja | `query_entities` / `count_entities` solo miran el espacio modelo. Las exportaciones solo plotean el layout Model. | Parámetro `layout` si hace falta. |
