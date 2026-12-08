!macro FrameBoardAssociation action
  Push $0
  ClearErrors
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --frame-${action}-boards' $0
  ${If} ${Errors}
  ${OrIf} $0 != 0
    DetailPrint "Could not ${action} .frame files for this user."
  ${EndIf}
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro FrameBoardAssociation "register"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode != 1
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    !insertmacro FrameBoardAssociation "unregister"
  ${EndIf}
!macroend
