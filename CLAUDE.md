# CLAUDE.md

Guía para agentes que trabajan en este repositorio y **auditoría del 5 de diciembre de 2026 (Claude Opus 5.5)**.
Lee también `AGENTS.md` (convenciones del workspace) y `README.md` (uso de las herramientas).

## Qué es

Servidor MCP en TypeScript (`src/`) para AutoCAD 2026, con dos caminos:

| Camino | Dónde | Cómo |
|---|---|---|
| **Plugin en vivo** | `autocad-plugin/` (.NET 8, `HttpServer.cs` + `CommandProcessor.cs`) | `src/autocadClient.ts` hace POST a `http://localhost:12345/` con `{command, args}` y `Authorization: Bearer $MCP_AUTOCAD_TOKEN`. El plugin ejecuta en el hilo de AutoCAD con `ExecuteInCommandContextAsync`. |
| **Headless** | `src/accoreconsole.ts` | `export_to_pdf/dxf/image`, `batch_export`, `execute_script_file` y el fallback de `generate_house_plan` generan un `.scr` y lanzan `accoreconsole.exe`. |

El mapeo nombre de herramienta → comando del plugin está en `pluginCommandMap` (`src/index.ts`). El plugin normaliza el nombre (minúsculas, sin `_`). **Los nombres de los parámetros del esquema (`ListTools` en `src/index.ts`) deben coincidir con lo que lee `CommandProcessor.cs`.** Ese desajuste fue el origen del fallo más grave (ver auditoría).

## Comandos

```powershell
npm run build                         # tsc → dist/ (dist/ está versionado: compílalo antes de commitear cambios en src/)
npm test                              # tests TS sin AutoCAD (node:test, src/tests/*.test.ts)
$env:AUTOCAD_IT=1; npm test           # + exportaciones reales con accoreconsole (≈10 s)
npm run test:plugin                   # tests del plugin sin AutoCAD (tests/plugin-math, enlaza PluginMath.cs)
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

## Plugin en vivo: limitaciones conocidas

- `ExecuteInCommandContextAsync` solo corre cuando AutoCAD está libre en la línea de comandos. Con un comando esperando entrada (p. ej. un `run_command` encolado e incompleto), todas las peticiones esperan, y el cliente ve un timeout (`AUTOCAD_PLUGIN_TIMEOUT_MS`, 30 s).
- `run_command` sin `wait` y `undo` están encolados: verifica el resultado. `run_command` con `wait: true` usa `Editor.CommandAsync`, pero no acepta LISP.

---

## Auditoría — Claude Opus 5.5, 2026-12-05

Alcance: `src/`, `autocad-plugin/`, `scripts/install-plugin.ps1` y los 8 fallos de `prompt.md` (uso real con un terreno UTM 21S en metros). Rama `fix/mcp-real-use-bugs`.

### Estado de verificación

| # | Fallo | Commit | Verificación |
|---|---|---|---|
| 1 | `add_angular_dimension` ignoraba sus puntos → cota en (0,0) | `fc5a5c6` | Tests sin AutoCAD: mapeo de claves y ángulos P1..P4 = 98°30'17", 94°25'29", 90°36'29", 76°27'46". **No probado en AutoCAD en vivo.** |
| 2 | `get_drawing_extents` obsoleto | `93e67be` | Test del acumulador; compila. **No probado en vivo.** |
| 3 | `save_drawing` sin path → HTTP 500 | `febb68e` | Compila. **No probado en vivo.** |
| 4 | `export_to_pdf` / `export_to_image` fallaban siempre | `42d5ed0` | **Verificado con accoreconsole**: fallo reproducido; PDF A4/A3, PNG, JPG y DXF generados por el servidor MCP; PDF e imágenes abiertos y con el terreno completo. |
| 5 | `temp/*.scr` en el cwd del cliente | `42d5ed0`, `120069c` | **Verificado**: servidor lanzado desde otra carpeta, sin `temp/` y con la carpeta temporal vacía al terminar. |
| 6 | Timeouts de 5 s, comandos encolados | `916a8ee` | Test del timeout; compila. `wait=true` y el zoom síncrono **no probados en vivo**. |
| 7 | Cotas y tablas con tamaños inservibles | `fc5a5c6`, `d38acdc` | Compila. **No probado en vivo** (las APIs de márgenes de celda y overrides de cota solo se validaron al compilar). |
| 8 | `get_entity_properties` sin geometría de cotas | `fc5a5c6` | Compila. **No probado en vivo.** |

En esta sesión el plugin no se cargó en AutoCAD: el bundle de `ApplicationPlugins` no hizo autoload y no se llegó a hacer un NETLOAD válido. Falta correr el caso de prueba del plugin de `prompt.md` (pasos 1 a 4).

### Hallazgos adicionales corregidos

| Severidad | Hallazgo | Corrección |
|---|---|---|
| Alta | `auto_dimension_room`: el esquema manda `minX…maxY` y el plugin leía `x1…y2` → las 4 cotas iban a (0,0). | Lee `minX…` (con `x1…` como alias). |
| Alta | `trim_entity` / `extend_entity` encolaban `TRIM <handle>` (no selecciona nada) y respondían `success`. | Recorte/extensión geométricos reales (`GetSplitCurves`, `IntersectWith`). |
| Alta | `create_block_definition`: ignoraba `entityHandles` (siempre "handles array is required") y desplazaba el bloque −base dos veces (Origin = base y además traslado). | Lee `entityHandles`, Origin = (0,0) y `DeepCloneObjects`. |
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
| Alta | **Autoload del bundle**: en esta sesión AutoCAD arrancó sin cargar el plugin, y no se investigó la causa (¿`SECURELOAD`, `TRUSTEDPATHS`, `PackageContents.xml` sin `SeriesMin`?). | Revisar con `APPAUTOLOAD`/`SECURELOAD`. Considerar añadir `SeriesMin="R25.1"` y la ruta del bundle a `TRUSTEDPATHS` en el instalador. |
| Media | Seguridad del puente HTTP: token por defecto `default-secret-token` en el cliente y el plugin, comparación no constante, y `run_command` / `run_lsp_script` ejecutan cualquier comando o LISP. Solo escucha en `localhost`. | Generar un token aleatorio en `install-plugin.ps1`, rechazar el token por defecto y usar `CryptographicOperations.FixedTimeEquals`. |
| Media | `copy_entities` / `mirror_entities` usan `Entity.Clone()`: en bloques con atributos se pierden los atributos. | `db.DeepCloneObjects` como en `create_block_definition`. |
| Media | `ExecuteInCommandContextAsync` bloquea todas las peticiones mientras un comando espera entrada. | Añadir un comando `cancel` que haga `SendStringToExecute("\x03\x03")` desde el hilo HTTP, o detectar `CMDACTIVE` antes de encolar. |
| Baja | `generate_house_plan` recarga el LSP generador antes de `extract_context`: regenera la casa entera y vuelve a guardar. Además usa rutas fijas en `outputs/`. | Cargar solo `extract_context.lsp`. |
| Baja | Puerto `12345` fijo en el plugin (el cliente sí lee `AUTOCAD_PLUGIN_URL`). | Leer una variable de entorno. |
| Baja | Higiene del repo: `dist/`, `autocad-plugin/bin` y `obj/` están versionados. `.gitignore` ignora `package.json` (que igual está versionado) y `package-lock.json`, así que las instalaciones no son reproducibles. El script `lint` usa eslint sin dependencia. `.env.example` apunta a AutoCAD 2024. | Dejar de versionar artefactos, versionar `package-lock.json` y quitar o configurar `lint`. |
| Baja | `query_entities` / `count_entities` solo miran el espacio modelo. Las exportaciones solo plotean el layout Model. | Parámetro `layout` si hace falta. |
