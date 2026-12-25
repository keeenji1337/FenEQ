; FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
; SPDX-License-Identifier: Apache-2.0
; Both run before the installer looks for running copies of the program and closes them by force.

!macro FENEQ_STOP how
  ClearErrors
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" ${how}' $0
  ${If} ${Errors}
  ${OrIf} $0 <> 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Не у всех приложений получилось вернуть громкость. Если какое-то звучит тихо, прибавь его в микшере громкости Windows." /SD IDOK
  ${EndIf}
!macroend

; The program that has asked for an update is closed by now. If the update breaks off, somebody has to start it again.
Var FENEQ_AGAIN

Function .onInstFailed
  ${If} $FENEQ_AGAIN != ""
  ${AndIf} ${FileExists} "$FENEQ_AGAIN"
    ${GetParameters} $R0
    ${GetOptions} $R0 "/ARGS" $R1
    nsis_tauri_utils::RunAsUser "$FENEQ_AGAIN" "$R1"
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode = 1
    StrCpy $FENEQ_AGAIN "$INSTDIR\${MAINBINARYNAME}.exe"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro FENEQ_STOP "--stop"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode = 1
    !insertmacro FENEQ_STOP "--stop"
  ${Else}
    !insertmacro FENEQ_STOP "--stop --forget"
  ${EndIf}
!macroend
