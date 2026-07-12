;;; completar_plano_pendiente.lsp
;;; Completa el plano de vivienda unifamiliar trapezoidal en draw.dwg
;;; - Crea capas con colores segun nomenclatura
;;; - Reasigna entidades existentes a sus capas correctas
;;; - Agrega 3er arbol en el atrio
;;; - Agrega etiquetas de habitaciones y simbolo Norte
;;; Origen del terreno: (0,0) usuario = CAD (62.997871, 43.408247) - esquina NE frente

(defun c:CompletarPlano ( / )
  (setvar "CMDECHO" 0)
  (setvar "OSMODE" 0)

  ;; ─── HELPERS ─────────────────────────────────────────────────────────

  ;; Cambiar capa de entidad por handle
  (defun chg-layer (handle newlayer / ent ed)
    (setq ent (handent handle))
    (if ent
      (progn
        (setq ed (entget ent))
        (entmod (subst (cons 8 newlayer) (assoc 8 ed) ed))
      )
      (princ (strcat "\n[WARN] Handle no encontrado: " handle))
    )
  )

  ;; Crear entidad TEXT via entmake (justificacion izquierda-baseline)
  (defun make-text (x y h txt lyr)
    (entmake
      (list
        (cons 0 "TEXT")
        (cons 8 lyr)
        (cons 10 (list x y 0.0))
        (cons 40 h)
        (cons 1 txt)
        (cons 50 0.0)
        (cons 7 "Standard")
      )
    )
  )

  ;; Crear LINE via entmake
  (defun make-line (x1 y1 x2 y2 lyr)
    (entmake
      (list
        (cons 0 "LINE")
        (cons 8 lyr)
        (cons 10 (list x1 y1 0.0))
        (cons 11 (list x2 y2 0.0))
      )
    )
  )

  ;; Crear CIRCLE via entmake
  (defun make-circle (cx cy r lyr)
    (entmake
      (list
        (cons 0 "CIRCLE")
        (cons 8 lyr)
        (cons 10 (list cx cy 0.0))
        (cons 40 r)
      )
    )
  )

  ;; ─── 1. CARGAR LINETYPE DASHED ────────────────────────────────────────
  (command "._-LINETYPE" "L" "DASHED" "" "")

  ;; ─── 2. CREAR CAPAS CON COLORES ───────────────────────────────────────
  ;; TERRENO_PERIMETRO - rojo (1), lw 0.40
  (command "._-LAYER" "M" "TERRENO_PERIMETRO" "C" "1" "TERRENO_PERIMETRO" "")

  ;; MUROS_INTERNOS - amarillo (2), lw 0.30
  (command "._-LAYER" "M" "MUROS_INTERNOS" "C" "2" "MUROS_INTERNOS" "")

  ;; ATRIO_VERDE - verde (3), lw 0.25
  (command "._-LAYER" "M" "ATRIO_VERDE" "C" "3" "ATRIO_VERDE" "")

  ;; ZONA_DESNIVEL - cian (4), linetype DASHED
  (command "._-LAYER" "M" "ZONA_DESNIVEL" "C" "4" "ZONA_DESNIVEL"
           "LT" "DASHED" "ZONA_DESNIVEL" "")

  ;; TEXTOS_NOTAS - blanco (7), lw 0.15
  (command "._-LAYER" "M" "TEXTOS_NOTAS" "C" "7" "TEXTOS_NOTAS" "")

  ;; ─── 3. REASIGNAR ENTIDADES EXISTENTES A SUS CAPAS ───────────────────

  ;; -- Perímetro del terreno (4 líneas en capa "0") --
  ;; handle 2CC: LINE muro recto derecho (35m), handle 2CD: LINE fondo (15m)
  ;; handle 2CE: LINE diagonal izquierda,      handle 2CF: LINE frente (6m)
  (chg-layer "2CC" "TERRENO_PERIMETRO")
  (chg-layer "2CD" "TERRENO_PERIMETRO")
  (chg-layer "2CE" "TERRENO_PERIMETRO")
  (chg-layer "2CF" "TERRENO_PERIMETRO")
  ;; Polilínea exterior del perímetro (Muros layer)
  (chg-layer "3BB" "TERRENO_PERIMETRO")

  ;; -- Muros internos --
  ;; 3BC: polilínea interior del perímetro (inner shell)
  (chg-layer "3BC" "MUROS_INTERNOS")
  ;; 3BD: pared horizontal superior corta
  (chg-layer "3BD" "MUROS_INTERNOS")
  ;; Paredes (particiones internas dobles)
  (chg-layer "3C3" "MUROS_INTERNOS")   ; cara exterior muro L-invertida
  (chg-layer "3D3" "MUROS_INTERNOS")   ; cara interior muro L-invertida
  (chg-layer "3C1" "MUROS_INTERNOS")   ; segmento vertical centro-norte
  (chg-layer "3CC" "MUROS_INTERNOS")   ; segmento vertical paralelo
  (chg-layer "3D0" "MUROS_INTERNOS")   ; segmento horizontal zona atrio
  (chg-layer "3CE" "MUROS_INTERNOS")   ; segmento horizontal paralelo
  (chg-layer "3BF" "MUROS_INTERNOS")   ; jamba puerta superior A
  (chg-layer "3BE" "MUROS_INTERNOS")   ; jamba puerta superior B
  (chg-layer "3D1" "MUROS_INTERNOS")   ; rampa/muro zona desnivel
  (chg-layer "3CD" "MUROS_INTERNOS")   ; muro paralelo rampa

  ;; -- Atrio de cristal --
  ;; 3C9: rectángulo atrio (4x4), 3C8: árbol 1, 2D1: árbol 2
  (chg-layer "3C9" "ATRIO_VERDE")
  (chg-layer "3C8" "ATRIO_VERDE")
  (chg-layer "2D1" "ATRIO_VERDE")

  ;; -- Zona desnivel (línea diagonal discontinua) --
  (chg-layer "2D4" "ZONA_DESNIVEL")

  ;; -- Textos existentes → TEXTOS_NOTAS --
  (chg-layer "2DA" "TEXTOS_NOTAS")   ; "ATRIO ARBOLES"
  (chg-layer "2D9" "TEXTOS_NOTAS")   ; "MURO RECTO (35.00 m)"
  (chg-layer "2D7" "TEXTOS_NOTAS")   ; "FONDO JARDIN (15.00 m)"
  (chg-layer "2D6" "TEXTOS_NOTAS")   ; "FRENTE CALLE (6.00 m)"
  (chg-layer "2D5" "TEXTOS_NOTAS")   ; "ZONA DESNIVEL -1.50m"

  ;; -- Cotas/Dimensiones → TEXTOS_NOTAS --
  (chg-layer "38F" "TEXTOS_NOTAS")   ; dim 17m
  (chg-layer "363" "TEXTOS_NOTAS")   ; dim 10m
  (chg-layer "30C" "TEXTOS_NOTAS")   ; dim 6m
  (chg-layer "2F4" "TEXTOS_NOTAS")   ; dim 15m
  (chg-layer "2DB" "TEXTOS_NOTAS")   ; dim 35m

  ;; ─── 4. TERCER ÁRBOL EN EL ATRIO ──────────────────────────────────────
  ;; Atrio box: X 56.498-60.498, Y 29.258-33.258  Centro: (58.498, 31.258)
  ;; Árbol 1: center (57.114, 30.258) r=0.50  - esquina inferior-izquierda
  ;; Árbol 2: center (59.114, 31.258) r=0.50  - centro-derecha
  ;; Árbol 3: esquina superior-izquierda del box
  (make-circle 57.614 32.258 0.45 "ATRIO_VERDE")

  ;; Label del atrio (debajo del box)
  (make-text 57.0 28.5 0.55 "ATRIO DE CRISTAL" "TEXTOS_NOTAS")

  ;; ─── 5. ETIQUETAS DE HABITACIONES ─────────────────────────────────────
  ;; Referencia: origen CAD del terreno = (62.998, 43.408)
  ;; Transformacion: CAD_X = 62.998 + user_X,  CAD_Y = 43.408 + user_Y
  ;;
  ;; ZONA NORTE (frente, Y=39-43):
  ;;   - COCHERA lineal 2.5m junto al muro recto derecho (X=60.5 a 63)
  ;;   - Dormitorio 2 y 3 "en batería" junto al muro diagonal izquierdo
  ;;
  ;; DORMITORIO 2  [user: X=-4.5, Y=-2]  → CAD (58.5, 41.4)
  (make-text 57.3 41.5 0.65 "DORMITORIO 2" "TEXTOS_NOTAS")

  ;; DORMITORIO 3  [user: X=-4.5, Y=-5.5] → CAD (58.5, 37.9)
  (make-text 57.3 38.0 0.65 "DORMITORIO 3" "TEXTOS_NOTAS")

  ;; COCHERA lineal a lo largo del muro recto derecho
  ;; [user: X=-1.2, Y=-2] → CAD (61.8, 41.4)
  (make-text 61.2 41.5 0.60 "COCHERA" "TEXTOS_NOTAS")
  (make-text 61.0 40.7 0.45 "(2.50m ancho)" "TEXTOS_NOTAS")

  ;; ZONA CENTRO:
  ;; COCINA / COMEDOR  [user: X=-2, Y=-16] → CAD (61.0, 27.4)
  (make-text 59.8 27.5 0.65 "COCINA / COMEDOR" "TEXTOS_NOTAS")

  ;; Hall de circulacion (zona pasillo / corredor junto al atrio)
  (make-text 60.0 35.0 0.50 "HALL / CORREDOR" "TEXTOS_NOTAS")

  ;; ZONA SUR (fondo):
  ;; DORMITORIO 1 (MASTER)  [user: X=-2, Y=-32] → CAD (61.0, 11.4)
  (make-text 59.3 12.5 0.65 "DORMITORIO 1 (MASTER)" "TEXTOS_NOTAS")
  (make-text 59.8 11.5 0.45 "(c/ bano privado)" "TEXTOS_NOTAS")

  ;; LIVING HUNDIDO  [user: X=-11, Y=-28] → CAD (52.0, 15.4)
  (make-text 48.8 15.8 0.65 "LIVING HUNDIDO (-1.50m)" "TEXTOS_NOTAS")
  (make-text 49.5 14.8 0.50 "(Terraza posterior)" "TEXTOS_NOTAS")

  ;; ─── 6. SÍMBOLO NORTE ─────────────────────────────────────────────────
  ;; Flecha apuntando al Norte (+Y = frente/calle)
  ;; Ubicado fuera del terreno, a la derecha: X=65.5, Y=44-50
  ;; Fuste de la flecha
  (make-line 65.2 44.5 65.2 48.5 "TEXTOS_NOTAS")
  ;; Cabeza de flecha (triángulo)
  (make-line 65.2 48.5 64.6 47.2 "TEXTOS_NOTAS")
  (make-line 65.2 48.5 65.8 47.2 "TEXTOS_NOTAS")
  (make-line 64.6 47.2 65.8 47.2 "TEXTOS_NOTAS")
  ;; "N" encima de la flecha
  (make-text 64.9 49.2 1.1 "N" "TEXTOS_NOTAS")
  ;; Etiqueta debajo
  (make-text 64.5 43.6 0.55 "NORTE" "TEXTOS_NOTAS")

  ;; ─── FINALIZAR ────────────────────────────────────────────────────────
  (command "._-LAYER" "S" "0" "")
  (command "._ZOOM" "E")
  (command "._QSAVE")

  (princ "\n>>> CompletarPlano: Capas, 3er arbol, etiquetas y NORTE agregados. DWG guardado. <<<")
  (princ)
)

(c:CompletarPlano)
