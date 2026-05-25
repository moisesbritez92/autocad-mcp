(defun c:DistributeRealElectrical ( / b_luz_techo b_llave b_toma_baja b_toma_media b_toma_ac b_ac_cassette b_llave_toma b_luz_exterior)
  (setvar "OSMODE" 0)
  (setvar "CMDECHO" 0)

  ;; Setup Layers
  (if (not (tblsearch "LAYER" "ELECTRICAL"))
      (command "._LAYER" "_M" "ELECTRICAL" "_C" "2" "" "")
      (setvar "CLAYER" "ELECTRICAL")
  )

  ;; Rutas de bloques (usando los archivos descriptos en el README)
  (setq b_luz_techo   "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/Luminaria_LED_sobre_cielo_razo.dwg")
  (setq b_luz_exterior "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/luminaria_led_adosar_varios_modelos.dwg")
  (setq b_llave       "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/1_llave_placa.dwg")
  (setq b_llave_toma  "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/llave_1_toma_corriente_tierra.dwg")
  (setq b_toma_baja   "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/toma_corriente_tierra_baja_altura.dwg")
  (setq b_toma_media  "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/toma_corriente_tierra_media_altura.dwg")
  (setq b_toma_ac     "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/toma_corriente_aire_acondicionado.dwg")
  (setq b_ac_cassette "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/aire_acondicionado_60kbtu_cassette.dwg")
  (setq panel_blk     "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/caja_conexion_4x4.dwg")

  ;; --- 1. ILUMINACION ---
  ;; Dormitorios
  (command "._-INSERT" b_luz_techo "2.00,2.45" "1" "1" "0")   ; Master Bed
  (command "._-INSERT" b_luz_techo "5.45,2.45" "1" "1" "0")   ; Bed 2
  (command "._-INSERT" b_luz_techo "8.60,2.45" "1" "1" "0")   ; Bed 3
  ;; Baños
  (command "._-INSERT" b_luz_techo "11.30,1.30" "1" "1" "0")  ; Sec Bath
  (command "._-INSERT" b_luz_techo "11.30,3.57" "1" "1" "0")  ; Main Bath
  ;; Áreas comunes y pasillo
  (command "._-INSERT" b_luz_techo "13.30,2.45" "1" "1" "0")  ; Entry Vestibule
  (command "._-INSERT" b_luz_techo "3.50,5.30" "1" "1" "0")   ; Pasillo izq
  (command "._-INSERT" b_luz_techo "10.50,5.30" "1" "1" "0")  ; Pasillo der
  (command "._-INSERT" b_luz_techo "3.50,8.10" "1" "1" "0")   ; Cocina
  (command "._-INSERT" b_luz_techo "10.80,8.10" "1" "1" "0")  ; Comedor
  ;; Terraza exterior
  (command "._-INSERT" b_luz_exterior "7.15,12.25" "1" "1" "0") ; Living ext

  ;; --- 2. AIRE ACONDICIONADO CENTRAL ---
  ;; Living Central
  (command "._-INSERT" b_ac_cassette "7.15,8.10" "1" "1" "0")

  ;; --- 3. INTERRUPTORES (Llaves) ---
  ;; Dormitorios (Pared interior horizontal)
  (command "._-INSERT" b_llave "2.50,4.50" "1" "1" "270")   ; Master Bed
  (command "._-INSERT" b_llave "4.90,4.50" "1" "1" "270")   ; Bed 2
  (command "._-INSERT" b_llave "8.05,4.50" "1" "1" "270")   ; Bed 3
  ;; Entrada Principal y Living
  (command "._-INSERT" b_llave "13.90,0.40" "1" "1" "90")   ; Entry (puerta principal)
  (command "._-INSERT" b_llave "9.30,6.10" "1" "1" "90")    ; Living / Pasillo
  (command "._-INSERT" b_llave "12.00,10.10" "1" "1" "270") ; Hacia la terraza
  ;; Baños (Combinación llave + toma media altura)
  (command "._-INSERT" b_llave_toma "10.75,4.50" "1" "1" "270")  ; Main Bath
  (command "._-INSERT" b_llave_toma "12.25,1.85" "1" "1" "180")  ; Sec Bath

  ;; --- 4. TOMACORRIENTES (Baja Altura, uso general) ---
  ;; Camas / Mesas de noche
  (command "._-INSERT" b_toma_baja "0.40,2.45" "1" "1" "0")     ; Master Bed (Pared izq)
  (command "._-INSERT" b_toma_baja "3.60,2.45" "1" "1" "180")   ; Master Bed (Pared der)
  (command "._-INSERT" b_toma_baja "4.05,2.45" "1" "1" "0")     ; Bed 2 (Pared izq)
  (command "._-INSERT" b_toma_baja "6.85,2.45" "1" "1" "180")   ; Bed 2 (Pared der)
  (command "._-INSERT" b_toma_baja "7.30,2.45" "1" "1" "0")     ; Bed 3 (Pared izq)
  (command "._-INSERT" b_toma_baja "9.90,2.45" "1" "1" "180")   ; Bed 3 (Pared der)
  ;; Sala de estar (TV, etc)
  (command "._-INSERT" b_toma_baja "0.40,7.10" "1" "1" "0")     ; Living izq (TV)
  (command "._-INSERT" b_toma_baja "13.90,7.10" "1" "1" "180")  ; Living der
  (command "._-INSERT" b_toma_baja "13.90,2.50" "1" "1" "180")  ; Entry (Pared este)

  ;; --- 5. TOMACORRIENTES (Media Altura, cocina) ---
  (command "._-INSERT" b_toma_media "0.40,9.50" "1" "1" "0")    ; Cocina Mesada
  (command "._-INSERT" b_toma_media "3.00,10.20" "1" "1" "270") ; Cocina Electrodomésticos

  ;; --- 6. TOMACORRIENTES (Para AC) ---
  (command "._-INSERT" b_toma_ac "2.00,0.40" "1" "1" "90")      ; AC Master Bed
  (command "._-INSERT" b_toma_ac "5.45,0.40" "1" "1" "90")      ; AC Bed 2
  (command "._-INSERT" b_toma_ac "13.90,8.50" "1" "1" "180")    ; AC Living apoyo

  ;; --- 7. CAJA DE PASO / TABLERO (En el pasillo) ---
  (command "._-INSERT" panel_blk "13.90,3.50" "1" "1" "180") 

  (command "._ZOOM" "_E")
  (princ "\nReal electrical blocks distributed.")
  (princ)
)