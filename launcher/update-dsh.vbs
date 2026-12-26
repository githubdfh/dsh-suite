Option Explicit

Dim fso, shell, dir, ps, command
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

dir = fso.GetParentFolderName(WScript.ScriptFullName)
' Engine: PowerShell 7 (pwsh); DSH tooling uses pwsh 7 too. Fall back to 5.1 only if pwsh is missing.
ps = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\PowerShell\7\pwsh.exe"
If Not fso.FileExists(ps) Then
    ps = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
End If

command = """" & ps & """ -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\update-dsh.ps1"" -Channel newest"
shell.Run command, 0, True
