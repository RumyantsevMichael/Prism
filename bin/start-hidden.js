// Windows Script Host starter for Prism's personal server; Prism runs it with cscript on Windows only.
// It starts the command that PRISM_LAUNCH_COMMAND names, hidden and without waiting, through WScript.Shell's Run, which passes the new
// process none of this process's handles, so the server never holds open the output of the host session that started it.
// Run expands %NAME% in that command once, so Prism's command names its paths only through variables, whose values Run leaves as they are.
var shell = new ActiveXObject("WScript.Shell");
var environment = shell.Environment("PROCESS");
var command = environment("PRISM_LAUNCH_COMMAND");
environment.Remove("PRISM_LAUNCH_COMMAND");
if (!command) WScript.Quit(2);
shell.Run(command, 0, false);
WScript.Quit(0);
