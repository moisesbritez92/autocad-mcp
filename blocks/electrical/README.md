# Contexto de Bloques Eléctricos (Electrical Blocks)

Este documento proporciona contexto a otros agentes y herramientas sobre los bloques AutoCAD disponibles en la carpeta `blocks/electrical` y su propósito dentro de un plano arquitectónico o eléctrico 2D.

## Simbología Eléctrica Disponible

| Archivo DWG | Clasificación | Descripción / Uso Recomendado |
| ----------- | ------------- | ----------------------------- |
| **`1_llave_placa.dwg`** | Interruptores (Switches) | Llave de un solo punto o interruptor simple. Se posiciona en las paredes junto a las puertas (~0.15m del marco) para encender/apagar luces de una habitación. |
| **`1_llave_tipo_escalera.dwg`** | Interruptores (Switches) | Interruptor de combinación o "tipo escalera" (Three-way). Usado en pasillos largos o habitaciones con entradas dobles, permite controlar la misma luz desde dos puntos distintos. |
| **`llave_1_toma_corriente_tierra.dwg`** | Mixtos | Placa mixta que contiene 1 interruptor (llave) y 1 tomacorriente con neutro/tierra. Ideal para baños pequeños o espacios compactos. |
| **`llave_2_puntos_toma_corriente_tierra.dwg`** | Mixtos | Placa mixta extendida con 2 interruptores (control de dos luces o ventilador/luz) más 1 tomacorriente con tierra. |
| **`toma_corriente_tierra_baja_altura.dwg`** | Tomacorrientes (Sockets) | Tomacorriente estándar con conexión a tierra ubicado a baja altura (~0.30m a 0.40m del piso). Este es el de uso general para dormitorios, salas de estar y oficinas. |
| **`toma_corriente_tierra_media_altura.dwg`** | Tomacorrientes (Sockets) | Tomacorriente con conexión a tierra ubicado a media altura (~1.10m a 1.20m). Usado típicamente sobre los mesones de la cocina, baños y mesas de trabajo. |
| **`toma_corriente_shucko_general.dwg`** | Tomacorrientes (Sockets) | Tomacorriente tipo Schuko (estándar europeo F) de uso general pesado. Generalmente maneja mejor cargas y cuenta con protección alta. |
| **`toma_corriente_aire_acondicionado.dwg`** | Tomacorrientes Especiales | Toma dedicada o de alta capacidad (220V/alta corriente). Se ubica comúnmente a altura elevada cerca del equipo tipo Split, o a nivel piso para los de torre. |
| **`toma_corriente_luz_de_emergencia.dwg`** | Tomacorrientes Especiales | Toma ubicada a nivel alto en techos o dintel de puertas vehiculares y pasillos públicos, exclusivamente provista para alimentar luminarias autónomas de emergencia. |
| **`luminaria_led_60x60_ceil.dwg`** | Iluminación (Lighting) | Panel LED cuadrado (60x60 cm). Típico de cielo raso tipo Armstrong modular en ambientes de oficina y cocinas comerciales. |
| **`luminaria_led_adosar_varios_modelos.dwg`** | Iluminación (Lighting) | Luminaria básica adosable al ras del techo con opciones de modelos. Usada típicamente en cocheras, pasillos y áreas de tránsito no falso techo. |
| **`Luminaria_LED_sobre_cielo_razo.dwg`** | Iluminación (Lighting) | Plafón/Luminaria empotrable en placa de yeso o Durlock (cielo raso). Usada para iluminación limpia ("ojos de buey", spots). |
| **`aire_acondicionado_60kbtu_cassette.dwg`** | Climatización (HVAC) | Unidad interior de aire acondicionado tipo Cassette de gran potencia (~60,000 BTU) que va incrustado y centrado en el falso techo. Ideal para espacios amplios, locales o salas grandes de la casa. |
| **`caja_conexion_4x4.dwg`** | Accesorios de red (Boxes) | Caja de paso, conexión o derivación cuadrada (4x4"). Embutida en la pared para cruce de cables. |
| **`caja_conexion_hexagonall.dwg`** | Accesorios de red (Boxes) | Caja de registro octogonal (o hexagonal). Usualmente en losa (techo) para el colgante y centro de luz. |
| **`equipo_fotocelula.dwg`** | Accesorios de red | Sensor fotocontrol/fotocélula. Se instala apuntando al exterior en terrazas, garajes o jardines para el encendido perimetral automático al atardecer. |

## Guía de Inserción Automática (AutoLISP / MCP)

1. **Layer/Capa**: Inserta los objetos en una capa dedicada a la distribución eléctrica con color resaltante para distinguirla de `WALLS` (Ej: `ELECTRICAL`, color Amarillo `2` o Cyan `4`).
2. **Rotación**: 
   - **Iluminación / Techo**: Los paneles y focos se insertan en `0` grados a menos que el plénum demande alineación con cuadrículas (grids).
   - **Elementos de pared**: Los interruptores y tomacorrientes (switches/sockets) DEBEN usar rotación calculada (0, 90, 180, 270 grados) dependiendo del muro de soporte al cual pertenecen para no introducirlos cortando la pared ni apuntando al revés.
3. **Escala**: Asumir `X=1, Y=1` salvo la necesidad de magnificar por unidades inconsistentes en el DWG base. Cada modelo incluye su escala de representación 2D real.