Dim fso, shell, dir, nodeExe
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)

nodeExe = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe" ' fall back to PATH

shell.Run """" & nodeExe & """ """ & dir & "\launcher.cjs""", 0, False
