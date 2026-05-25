(defun c:TestInsertElectrical ()
  (setvar "OSMODE" 0)
  (setvar "CMDECHO" 0)
  
  ;; Insert the blocks at different coordinates
  (command "._-INSERT" "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/light_ceiling.dwg" "0,0" "1" "1" "0")
  (command "._-INSERT" "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/switch_single.dwg" "1,0" "1" "1" "0")
  (command "._-INSERT" "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/socket_standard.dwg" "2,0" "1" "1" "0")
  (command "._-INSERT" "c:/Users/moise/Documents/010_MCP_CAD/blocks/electrical/panel_board.dwg" "3,0" "1" "1" "0")
  
  (command "._ZOOM" "_E")
  (princ "\nInserted test blocks successfully.")
  (princ)
)