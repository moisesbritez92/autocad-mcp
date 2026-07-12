;;; completar_habitaciones_pendiente.lsp
;;; Agrega particiones internas legibles para definir Dormitorio 2, Dormitorio 3
;;; y Master Suite sobre el dibujo existente.

(defun c:CompletarHabitacionesPendiente ( / oldlayer xdiag)
  (setvar "CMDECHO" 0)
  (setvar "OSMODE" 0)
  (setq oldlayer (getvar "CLAYER"))

  (defun xdiag (y)
    (+ 48.191323 (* (- y 8.558247) (/ (- 57.11418 48.191323) (- 43.258247 8.558247))))
  )

  (defun make-wall (pts /)
    (setvar "CLAYER" "MUROS_INTERNOS")
    (command "._PLINE")
    (foreach pt pts
      (command pt)
    )
    (command "C")
  )

  ;; Asegurar capa activa.
  (command "._-LAYER" "M" "MUROS_INTERNOS" "C" "2" "MUROS_INTERNOS" "")
  (setvar "CLAYER" "MUROS_INTERNOS")

  ;; ─── ZONA NORTE: DORMITORIOS 2 Y 3 ────────────────────────────────
  ;; Muro vertical que separa dormitorios del acceso/cochera lineal.
  (make-wall
    (list
      (list 60.347871 35.108247 0.0)
      (list 60.497871 35.108247 0.0)
      (list 60.497871 43.258247 0.0)
      (list 60.347871 43.258247 0.0)
    )
  )

  ;; División entre Dormitorio 2 y Dormitorio 3.
  (make-wall
    (list
      (list (xdiag 39.258247) 39.258247 0.0)
      (list 60.347871 39.258247 0.0)
      (list 60.497871 39.408247 0.0)
      (list (xdiag 39.408247) 39.408247 0.0)
    )
  )

  ;; Cierre inferior de Dormitorio 3 hacia el hall central.
  (make-wall
    (list
      (list (xdiag 34.958247) 34.958247 0.0)
      (list 60.347871 34.958247 0.0)
      (list 60.497871 35.108247 0.0)
      (list (xdiag 35.108247) 35.108247 0.0)
    )
  )

  ;; ─── ZONA SUR: MASTER SUITE + BANO PRIVADO ────────────────────────
  ;; Tabique vertical que conforma la suite principal en el costado oriente.
  (make-wall
    (list
      (list 58.197871 8.558247 0.0)
      (list 58.347871 8.558247 0.0)
      (list 58.347871 20.780087 0.0)
      (list 58.197871 20.780087 0.0)
    )
  )

  ;; División horizontal del baño privado dentro de la master suite.
  (make-wall
    (list
      (list 58.347871 14.058247 0.0)
      (list 62.847871 14.058247 0.0)
      (list 62.847871 14.208247 0.0)
      (list 58.347871 14.208247 0.0)
    )
  )

  (setvar "CLAYER" oldlayer)
  (command "._ZOOM" "E")
  (command "._QSAVE")
  (princ "\n>>> CompletarHabitacionesPendiente: particiones de dormitorios agregadas y DWG guardado. <<<")
  (princ)
)

(c:CompletarHabitacionesPendiente)