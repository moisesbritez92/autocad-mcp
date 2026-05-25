(defun c:DistributeElectrical ( / light_blk switch_blk socket_blk panel_blk)
  (setvar "OSMODE" 0)
  (setvar "CMDECHO" 0)

  ;; Crear la capa ELECTRICAL si no existe, o establecerla como actual
  (if (not (tblsearch "LAYER" "ELECTRICAL"))
      (command "._LAYER" "_M" "ELECTRICAL" "_C" "2" "" "") ; Color 2 = Amarillo
      (setvar "CLAYER" "ELECTRICAL")
  )

  ;; Rutas absolutas a los bloques almacenados
  (setq light_blk  "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/light_ceiling.dwg")
  (setq switch_blk "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/switch_single.dwg")
  (setq socket_blk "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/socket_standard.dwg")
  (setq panel_blk  "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/panel_board.dwg")

  ;; --- 1. LUMINARIAS DE TECHO (Centros de las habitaciones) ---
  (command "._-INSERT" light_blk "2.00,2.45" "1" "1" "0")   ; Master Bed
  (command "._-INSERT" light_blk "5.45,2.45" "1" "1" "0")   ; Bed 2
  (command "._-INSERT" light_blk "8.60,2.45" "1" "1" "0")   ; Bed 3
  (command "._-INSERT" light_blk "11.30,1.30" "1" "1" "0")  ; Sec Bath
  (command "._-INSERT" light_blk "11.30,3.57" "1" "1" "0")  ; Main Bath
  (command "._-INSERT" light_blk "13.30,2.45" "1" "1" "0")  ; Entry Vestibule
  
  ;; Pasillo (Hallway)
  (command "._-INSERT" light_blk "3.50,5.30" "1" "1" "0")
  (command "._-INSERT" light_blk "7.15,5.30" "1" "1" "0")
  (command "._-INSERT" light_blk "10.50,5.30" "1" "1" "0")
  
  ;; Living / Comedor / Cocina
  (command "._-INSERT" light_blk "3.50,8.10" "1" "1" "0")
  (command "._-INSERT" light_blk "7.15,8.10" "1" "1" "0")
  (command "._-INSERT" light_blk "10.80,8.10" "1" "1" "0")
  
  ;; Terraza
  (command "._-INSERT" light_blk "7.15,12.25" "1" "1" "0")

  ;; --- 2. INTERRUPTORES (Al lado de las puertas) ---
  ;; Interruptor se asume orientado horizontal en 0 grados. Rotamos para alinear.
  (command "._-INSERT" switch_blk "2.50,4.50" "1" "1" "270")   ; Master Bed (adentro del cuarto)
  (command "._-INSERT" switch_blk "4.90,4.50" "1" "1" "270")   ; Bed 2
  (command "._-INSERT" switch_blk "8.05,4.50" "1" "1" "270")   ; Bed 3
  (command "._-INSERT" switch_blk "10.75,4.50" "1" "1" "270")  ; Main Bath
  (command "._-INSERT" switch_blk "12.25,1.85" "1" "1" "180")  ; Sec Bath
  (command "._-INSERT" switch_blk "13.90,0.40" "1" "1" "90")   ; Entry (puerta principal)
  (command "._-INSERT" switch_blk "9.30,6.10" "1" "1" "90")    ; Living (entrada al living desde el hall)
  (command "._-INSERT" switch_blk "12.00,10.10" "1" "1" "270") ; Terraza (interruptor interior para luz exterior)

  ;; --- 3. TOMACORRIENTES (En las paredes) ---
  (command "._-INSERT" socket_blk "0.40,2.45" "1" "1" "0")     ; Master Bed (Pared izq)
  (command "._-INSERT" socket_blk "3.60,2.45" "1" "1" "180")   ; Master Bed (Pared der)
  (command "._-INSERT" socket_blk "4.05,2.45" "1" "1" "0")     ; Bed 2 (Pared izq)
  (command "._-INSERT" socket_blk "6.85,2.45" "1" "1" "180")   ; Bed 2 (Pared der)
  (command "._-INSERT" socket_blk "7.30,2.45" "1" "1" "0")     ; Bed 3 (Pared izq)
  (command "._-INSERT" socket_blk "9.90,2.45" "1" "1" "180")   ; Bed 3 (Pared der)
  
  ;; Tomacorrientes en zona social (Living / Cocina / Comedor)
  (command "._-INSERT" socket_blk "0.40,8.10" "1" "1" "0")     ; Living izq
  (command "._-INSERT" socket_blk "13.90,8.10" "1" "1" "180")  ; Living der
  (command "._-INSERT" socket_blk "0.40,9.50" "1" "1" "0")     ; Cocina izq
  (command "._-INSERT" socket_blk "4.00,6.10" "1" "1" "90")    ; Pasillo a living (pared horizontal sur)
  (command "._-INSERT" socket_blk "13.90,2.50" "1" "1" "180")  ; Entry (Pared este)
  
  ;; Tomacorrientes en los baños (usualmente cerca del lavamanos)
  (command "._-INSERT" socket_blk "11.50,4.50" "1" "1" "270")  ; Main Bath
  (command "._-INSERT" socket_blk "11.50,0.40" "1" "1" "90")   ; Sec Bath

  ;; --- 4. TABLERO ELÉCTRICO ---
  ;; Colocado en el Vestíbulo de entrada (Pared este o pasillo)
  (command "._-INSERT" panel_blk "13.90,3.50" "1" "1" "180") 

  ;; Zoom extents para ver el resultado
  (command "._ZOOM" "_E")
  (princ "\nElectrical distribution completed.")
  (princ)
)