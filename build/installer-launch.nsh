!include WordFunc.nsh

; Steam 바로가기 대상이 설치 파일로 남아 있어도, 같은 버전 이상이 이미 설치되어 있으면
; 다시 설치하지 않고 설치된 런처를 연다. 자동 업데이트(--updated)와 무인 설치(/S)는 평소대로 설치한다.
; 실행 후 바로 끝내야 설치 프로그램 단일 실행 잠금이 풀려 이후 업데이트 설치가 막히지 않는다.
; 설치를 다시 하고 싶으면 실행 옵션에 --reinstall을 붙인다.
!macro customInit
  ${IfNot} ${isUpdated}
  ${AndIfNot} ${Silent}
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "--reinstall" $R1
    ${If} ${Errors}
      ReadRegStr $R2 SHCTX "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
      ${If} $R2 != ""
      ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ${VersionCompare} "$R2" "${VERSION}" $R3
        ${If} $R3 != 2
          SetOutPath $INSTDIR
          ClearErrors
          Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
          ; 설치된 런처를 열지 못하면 평소처럼 다시 설치해 복구한다.
          ${IfNot} ${Errors}
            !insertmacro quitSuccess
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
