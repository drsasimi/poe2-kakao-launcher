; Wine's PowerShell stub returns 0 without executing commands.
; Backport the capability probe from electron-builder #10442 for 26.18.1.
!macroundef IS_POWERSHELL_AVAILABLE
!macro IS_POWERSHELL_AVAILABLE
  Var /GLOBAL IsPowerShellAvailable
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "if (Get-Command Get-CimInstance -ErrorAction SilentlyContinue) { exit 37 } else { exit 1 }"`
  Pop $0

  ${if} $0 == 37
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "if ((Get-ExecutionPolicy -Scope Process) -eq 'Restricted') { exit 1 } else { exit 0 }"`
    Pop $0
  ${else}
    StrCpy $0 1
  ${endIf}

  ${if} $0 != 0
    StrCpy $0 1
  ${endIf}
  StrCpy $IsPowerShellAvailable $0
!macroend
