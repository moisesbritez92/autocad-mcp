(vl-load-com)

(setq *ppag-ox* 62.997871)
(setq *ppag-oy* 43.408247)
(setq *ppag-wall* 0.15)

(defun ppag-u->cad (pt)
  (list (+ *ppag-ox* (car pt)) (+ *ppag-oy* (cadr pt)))
)

(defun ppag-u->cad3 (pt / p)
  (setq p (ppag-u->cad pt))
  (list (car p) (cadr p) 0.0)
)

(defun ppag-add2 (a b)
  (list (+ (car a) (car b)) (+ (cadr a) (cadr b)))
)

(defun ppag-sub2 (a b)
  (list (- (car a) (car b)) (- (cadr a) (cadr b)))
)

(defun ppag-scale2 (v s)
  (list (* (car v) s) (* (cadr v) s))
)

(defun ppag-len2 (v)
  (sqrt (+ (* (car v) (car v)) (* (cadr v) (cadr v))))
)

(defun ppag-line-x-at-y (p1 p2 y / x1 y1 x2 y2)
  (setq x1 (car p1)
        y1 (cadr p1)
        x2 (car p2)
        y2 (cadr p2))
  (+ x1 (* (- y y1) (/ (- x2 x1) (- y2 y1))))
)

(defun ppag-make-poly-user (pts layer / data)
  (setq data
    (append
      (list
        '(0 . "LWPOLYLINE")
        '(100 . "AcDbEntity")
        (cons 8 layer)
        '(100 . "AcDbPolyline")
        (cons 90 (length pts))
        (cons 70 1)
      )
      (apply
        'append
        (mapcar
          '(lambda (pt)
             (list (cons 10 (ppag-u->cad pt)))
          )
          pts
        )
      )
    )
  )
  (entmakex data)
)

(defun ppag-make-line-user (p1 p2 layer ltype / data)
  (setq data
    (list
      '(0 . "LINE")
      '(100 . "AcDbEntity")
      (cons 8 layer)
      '(100 . "AcDbLine")
      (cons 10 (ppag-u->cad3 p1))
      (cons 11 (ppag-u->cad3 p2))
    )
  )
  (if ltype
    (setq data (append data (list (cons 6 ltype))))
  )
  (entmakex data)
)

(defun ppag-make-dashed-line-user (p1 p2 dash gap layer / vec len ux uy pos segStart segEnd)
  (setq vec (ppag-sub2 p2 p1))
  (setq len (ppag-len2 vec))
  (if (> len 0.0001)
    (progn
      (setq ux (/ (car vec) len))
      (setq uy (/ (cadr vec) len))
      (setq pos 0.0)
      (while (< pos len)
        (setq segStart (list (+ (car p1) (* ux pos)) (+ (cadr p1) (* uy pos))))
        (setq segEnd
          (list
            (+ (car p1) (* ux (min len (+ pos dash))))
            (+ (cadr p1) (* uy (min len (+ pos dash))))
          )
        )
        (ppag-make-line-user segStart segEnd layer nil)
        (setq pos (+ pos dash gap))
      )
    )
  )
)

(defun ppag-make-circle-user (center radius layer)
  (entmakex
    (list
      '(0 . "CIRCLE")
      '(100 . "AcDbEntity")
      (cons 8 layer)
      '(100 . "AcDbCircle")
      (cons 10 (ppag-u->cad3 center))
      (cons 40 radius)
    )
  )
)

(defun ppag-make-text-user (pt txt height rotation layer / p)
  (setq p (ppag-u->cad3 pt))
  (entmakex
    (list
      '(0 . "TEXT")
      '(100 . "AcDbEntity")
      (cons 8 layer)
      '(100 . "AcDbText")
      (cons 10 p)
      (cons 11 p)
      (cons 40 height)
      (cons 1 txt)
      (cons 50 rotation)
      (cons 7 "Standard")
      (cons 72 1)
      (cons 73 2)
    )
  )
)

(defun ppag-ensure-layer (name color lw / lay)
  (setq lay (tblsearch "LAYER" name))
  (if lay
    (progn
      (setq lay (subst (cons 62 (abs (atoi color))) (assoc 62 lay) lay))
      (if (assoc 370 lay)
        (setq lay (subst (cons 370 (fix (* 100 (atof lw)))) (assoc 370 lay) lay))
        (setq lay (append lay (list (cons 370 (fix (* 100 (atof lw)))))))
      )
      (if (assoc 6 lay)
        (setq lay (subst (cons 6 "Continuous") (assoc 6 lay) lay))
        (setq lay (append lay (list (cons 6 "Continuous"))))
      )
      (entmod lay)
    )
    (entmake
      (list
        '(0 . "LAYER")
        '(100 . "AcDbSymbolTableRecord")
        '(100 . "AcDbLayerTableRecord")
        (cons 2 name)
        '(70 . 0)
        (cons 62 (abs (atoi color)))
        '(6 . "Continuous")
        (cons 370 (fix (* 100 (atof lw))))
      )
    )
  )
)

(defun ppag-erase-layer-entities (name / ss)
  (setq ss (ssget "X" (list (cons 8 name))))
  (if ss
    (command "._ERASE" ss "")
  )
)

(defun ppag-hide-layer-if-exists (name)
  (if (tblsearch "LAYER" name)
    (progn
      (setq lay (tblsearch "LAYER" name))
      (setq lay (subst (cons 62 (- (abs (cdr (assoc 62 lay))))) (assoc 62 lay) lay))
      (entmod lay)
    )
  )
)

(defun c:RehacerPlanoPendienteAltaGama ( / diagA diagB diagVec diagLen diagInward
                                          diagOuterA diagOuterB diagInnerA diagInnerB
                                          xout xin )
  (setvar "CMDECHO" 0)
  (setvar "OSMODE" 0)
  (setvar "PLINEWID" 0.0)
  (setvar "TEXTSIZE" 0.40)

  (ppag-ensure-layer "ARQ_PERIMETRO" "7" "0.35")
  (ppag-ensure-layer "ARQ_MUROS_CARGA" "2" "0.30")
  (ppag-ensure-layer "ARQ_ATRIO_VIDRIO" "3" "0.18")
  (ppag-ensure-layer "ARQ_DESNIVEL" "4" "0.18")
  (ppag-ensure-layer "ARQ_TEXTOS_ANOT" "1" "0.18")
  (setvar "CLAYER" "ARQ_PERIMETRO")

  (ppag-erase-layer-entities "ARQ_PERIMETRO")
  (ppag-erase-layer-entities "ARQ_MUROS_CARGA")
  (ppag-erase-layer-entities "ARQ_ATRIO_VIDRIO")
  (ppag-erase-layer-entities "ARQ_DESNIVEL")
  (ppag-erase-layer-entities "ARQ_TEXTOS_ANOT")

  (ppag-hide-layer-if-exists "TERRENO_PERIMETRO")
  (ppag-hide-layer-if-exists "MUROS_INTERNOS")
  (ppag-hide-layer-if-exists "ATRIO_VERDE")
  (ppag-hide-layer-if-exists "ZONA_DESNIVEL")
  (ppag-hide-layer-if-exists "TEXTOS_NOTAS")
  (ppag-hide-layer-if-exists "Muros")
  (ppag-hide-layer-if-exists "Paredes")
  (ppag-hide-layer-if-exists "0")

  ;; Lote base y retiro tecnico respecto a la diagonal oeste.
  (setq diagA (list -15.0 -35.0))
  (setq diagB (list -6.0 0.0))
  (setq diagVec (ppag-sub2 diagB diagA))
  (setq diagLen (ppag-len2 diagVec))
  (setq diagInward (list (/ (cadr diagVec) diagLen) (/ (- (car diagVec)) diagLen)))
  (setq diagOuterA (ppag-add2 diagA (ppag-scale2 diagInward 1.00)))
  (setq diagOuterB (ppag-add2 diagB (ppag-scale2 diagInward 1.00)))
  (setq diagInnerA (ppag-add2 diagA (ppag-scale2 diagInward 1.15)))
  (setq diagInnerB (ppag-add2 diagB (ppag-scale2 diagInward 1.15)))

  (defun xout (y)
    (ppag-line-x-at-y diagOuterA diagOuterB y)
  )

  (defun xin (y)
    (ppag-line-x-at-y diagInnerA diagInnerB y)
  )

  ;; FASE 2: perimetro del lote.
  (ppag-make-poly-user
    (list
      (list 0.0 0.0)
      (list 0.0 -35.0)
      (list -15.0 -35.0)
      (list -6.0 0.0)
    )
    "ARQ_PERIMETRO"
  )

  ;; FASE 3: atrio de vidrio y tres arboles.
  (ppag-make-poly-user
    (list
      (list -7.75 -20.75)
      (list -3.25 -20.75)
      (list -3.25 -25.25)
      (list -7.75 -25.25)
    )
    "ARQ_ATRIO_VIDRIO"
  )
  (ppag-make-circle-user (list -5.50 -23.00) 0.50 "ARQ_ATRIO_VIDRIO")
  (ppag-make-circle-user (list -4.70 -22.20) 0.40 "ARQ_ATRIO_VIDRIO")
  (ppag-make-circle-user (list -6.20 -23.80) 0.45 "ARQ_ATRIO_VIDRIO")

  ;; FASE 4: linea de desnivel.
  (ppag-make-dashed-line-user (list -5.0 -35.0) (list -15.0 -18.0) 0.45 0.25 "ARQ_DESNIVEL")

  ;; FASE 5: muros de 0.15 m como poligonos cerrados, sin rehacer el lote original.
  ;; Muro exterior diagonal respetando retiro tecnico de 1.00 m.
  (ppag-make-poly-user
    (list
      (list (xout 0.0) 0.0)
      (list (xout -35.0) -35.0)
      (list (xin -35.0) -35.0)
      (list (xin 0.0) 0.0)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Muro exterior este apoyado sobre el lindero recto.
  (ppag-make-poly-user
    (list
      (list 0.0 0.0)
      (list 0.0 -35.0)
      (list -0.15 -35.0)
      (list -0.15 0.0)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Dormitorio 3 ampliado al frente.
  (ppag-make-poly-user
    (list
      (list (xout 0.0) 0.0)
      (list -3.35 0.0)
      (list -3.50 -0.15)
      (list (xin -0.15) -0.15)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -3.35 -0.15)
      (list -3.35 -2.30)
      (list -3.50 -2.30)
      (list -3.50 -0.15)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -3.35 -3.20)
      (list -3.35 -4.50)
      (list -3.50 -4.50)
      (list -3.50 -3.20)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Muro divisorio entre Dormitorio 3 y Dormitorio 2.
  (ppag-make-poly-user
    (list
      (list (xin -4.50) -4.50)
      (list -3.50 -4.50)
      (list -3.35 -4.65)
      (list (xin -4.65) -4.65)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Dormitorio 2 ampliado.
  (ppag-make-poly-user
    (list
      (list -3.35 -4.65)
      (list -3.35 -6.80)
      (list -3.50 -6.80)
      (list -3.50 -4.65)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -3.35 -7.70)
      (list -3.35 -9.00)
      (list -3.50 -9.00)
      (list -3.50 -7.70)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list (xin -9.00) -9.00)
      (list -3.50 -9.00)
      (list -3.35 -9.15)
      (list (xin -9.15) -9.15)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Pasillo principal: muro longitudinal en X = -1.50 con dos vanos a servicio.
  (ppag-make-poly-user
    (list
      (list -1.50 -5.50)
      (list -1.50 -12.70)
      (list -1.65 -12.70)
      (list -1.65 -5.50)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -1.50 -13.60)
      (list -1.50 -14.80)
      (list -1.65 -14.80)
      (list -1.65 -13.60)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -1.50 -15.70)
      (list -1.50 -28.50)
      (list -1.65 -28.50)
      (list -1.65 -15.70)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Bano social y lavado/servicio compactados.
  (ppag-make-poly-user
    (list
      (list -3.15 -12.50)
      (list -3.15 -16.00)
      (list -3.30 -16.00)
      (list -3.30 -12.50)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -3.15 -12.50)
      (list -1.65 -12.50)
      (list -1.65 -12.65)
      (list -3.15 -12.65)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -3.15 -14.25)
      (list -1.65 -14.25)
      (list -1.65 -14.40)
      (list -3.15 -14.40)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -3.15 -16.00)
      (list -1.65 -16.00)
      (list -1.65 -16.15)
      (list -3.15 -16.15)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Master suite ampliada al sureste.
  (ppag-make-poly-user
    (list
      (list -5.65 -28.50)
      (list -5.65 -35.00)
      (list -5.50 -35.00)
      (list -5.50 -28.50)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -5.50 -28.50)
      (list -1.20 -28.50)
      (list -1.20 -28.65)
      (list -5.50 -28.65)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -0.30 -28.50)
      (list 0.0 -28.50)
      (list 0.0 -28.65)
      (list -0.30 -28.65)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -5.50 -35.00)
      (list 0.0 -35.00)
      (list 0.0 -34.85)
      (list -5.50 -34.85)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Bano master 2.00 x 3.00 ventilando al jardin.
  (ppag-make-poly-user
    (list
      (list -3.50 -31.85)
      (list -3.50 -35.00)
      (list -3.65 -35.00)
      (list -3.65 -31.85)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -5.50 -31.85)
      (list -4.20 -31.85)
      (list -4.20 -32.00)
      (list -5.50 -32.00)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -3.30 -31.85)
      (list -3.50 -31.85)
      (list -3.50 -32.00)
      (list -3.30 -32.00)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Living hundido al suroeste y apertura sur a terraza.
  (ppag-make-poly-user
    (list
      (list (xin -25.25) -25.25)
      (list -8.50 -25.25)
      (list -8.50 -25.40)
      (list (xin -25.40) -25.40)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list (xout -35.0) -35.0)
      (list -11.50 -35.0)
      (list -11.50 -34.85)
      (list (xin -34.85) -34.85)
    )
    "ARQ_MUROS_CARGA"
  )
  (ppag-make-poly-user
    (list
      (list -8.00 -35.0)
      (list -5.65 -35.0)
      (list -5.65 -34.85)
      (list -8.00 -34.85)
    )
    "ARQ_MUROS_CARGA"
  )

  ;; Escalinata ancha de 3.00 m con 5 peldanos.
  (ppag-make-line-user (list -8.50 -25.25) (list -8.50 -26.75) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -5.50 -25.25) (list -5.50 -26.75) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -8.50 -25.55) (list -5.50 -25.55) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -8.50 -25.85) (list -5.50 -25.85) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -8.50 -26.15) (list -5.50 -26.15) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -8.50 -26.45) (list -5.50 -26.45) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -8.50 -26.75) (list -5.50 -26.75) "ARQ_TEXTOS_ANOT" nil)

  ;; Ejes principales de referencia.
  (ppag-make-line-user (list 0.0 0.60) (list 0.0 -35.60) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -1.50 0.60) (list -1.50 -35.60) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -3.50 0.60) (list -3.50 -35.60) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -5.50 0.60) (list -5.50 -35.60) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -15.50 0.0) (list 0.60 0.0) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -15.50 -4.50) (list 0.60 -4.50) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -15.50 -9.00) (list 0.60 -9.00) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -15.50 -20.75) (list 0.60 -20.75) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -15.50 -25.25) (list 0.60 -25.25) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -15.50 -28.50) (list 0.60 -28.50) "ARQ_TEXTOS_ANOT" nil)
  (ppag-make-line-user (list -15.50 -35.00) (list 0.60 -35.00) "ARQ_TEXTOS_ANOT" nil)

  (ppag-make-text-user (list 0.0 0.90) "A" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -1.50 0.90) "B" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -3.50 0.90) "C" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -5.50 0.90) "D" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list 0.90 0.0) "1" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list 0.90 -4.50) "2" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list 0.90 -9.00) "3" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list 0.90 -20.75) "4" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list 0.90 -25.25) "5" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list 0.90 -28.50) "6" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list 0.90 -35.00) "7" 0.40 0.0 "ARQ_TEXTOS_ANOT")

  ;; Rotulacion principal.
  (ppag-make-text-user (list -1.80 -2.50) "COCHERA" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -4.35 -2.25) "DORMITORIO 3 (AMPLIO)" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -4.85 -6.80) "DORMITORIO 2 (AMPLIO)" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -0.82 -16.80) "PASILLO PRINCIPAL" 0.40 1.57079632679 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -5.10 -14.20) "GRAN COCINA / COMEDOR" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -5.50 -19.90) "ATRIO DE CRISTAL (ARBOLES)" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -2.60 -29.90) "MASTER SUITE (CON VESTIDOR)" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -4.35 -33.40) "BANO MASTER" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -2.40 -13.25) "BANO SOCIAL" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -10.00 -29.80) "LIVING HUNDIDO DOBLE ALTURA (-1.50)" 0.40 0.0 "ARQ_TEXTOS_ANOT")
  (ppag-make-text-user (list -9.80 -33.80) "TERRAZA FLOTANTE" 0.40 0.0 "ARQ_TEXTOS_ANOT")

  (setvar "CLAYER" "ARQ_PERIMETRO")
  (command "._ZOOM" "_E")
  (command "._QSAVE")
  (princ "\n>>> RehacerPlanoPendienteAltaGama: planta arquitectonica regenerada en capas ARQ_* y DWG guardado. <<<")
  (princ)
)

(c:RehacerPlanoPendienteAltaGama)