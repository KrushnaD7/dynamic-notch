' Explorer "Send to" target: parks the selected files on the Dynamic Island shelf.
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "node """ & dir & "\scripts\island.js"" shelf"
For Each arg In WScript.Arguments
  cmd = cmd & " """ & arg & """"
Next
shell.Run cmd, 0, False
