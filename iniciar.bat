@echo off
cd /d "%~dp0"
title Mascote
where node >nul 2>nul || goto :nonode
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)" || goto :oldnode
rem Reinstall when package-lock.json is newer than what npm last installed (new dependency after an update).
node -e "const fs=require('fs');try{process.exit(fs.statSync('package-lock.json').mtimeMs>fs.statSync('node_modules/.package-lock.json').mtimeMs?1:0)}catch{process.exit(1)}" || (echo Instalando dependencias, aguarde... & call npm.cmd install || goto :fail)
call npm.cmd run build:overlay || goto :fail
rem shortcut: temporary voice test page, fixed port 3737; remove when voice commands move into the panel
start "" /min cmd /c "timeout /t 6 /nobreak >nul & explorer http://127.0.0.1:3737/teste-voz.html"
node src\index.ts --open
goto :end
:nonode
echo Node.js nao encontrado. Instale a versao LTS (22.18 ou mais nova) em https://nodejs.org e rode este arquivo de novo.
start "" https://nodejs.org
goto :end
:oldnode
echo Sua versao do Node.js e antiga. Instale a versao LTS (22.18 ou mais nova) em https://nodejs.org.
goto :end
:fail
echo Algo deu errado na instalacao. Veja as mensagens acima.
:end
pause
