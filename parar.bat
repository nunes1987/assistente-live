@echo off
cd /d "%~dp0"
rem Closes a running mascot: the node process listening on the configured port, its supervisor and the iniciar.bat window.
for /f %%p in ('node -p "(()=>{try{return require('./config.json').server.port||3737}catch{return 3737}})()"') do set PORT=%%p
powershell -NoProfile -ExecutionPolicy Bypass -Command "$found=$false; foreach($c in Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue){ $p=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $c.OwningProcess); if(-not $p -or $p.Name -ne 'node.exe'){continue}; $id=$p.ProcessId; $sup=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $p.ParentProcessId); if($sup -and $sup.Name -eq 'node.exe'){ $id=$sup.ProcessId; $win=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $sup.ParentProcessId); if($win -and $win.Name -eq 'cmd.exe' -and $win.CommandLine -like '*iniciar.bat*'){ $id=$win.ProcessId } }; taskkill /PID $id /T /F | Out-Null; $found=$true }; if($found){ Write-Host 'Mascote anterior fechado.'; Start-Sleep -Milliseconds 500 } else { Write-Host 'Nenhum mascote rodando.' }"
if /i not "%~1"=="--sem-pausa" timeout /t 3 >nul
