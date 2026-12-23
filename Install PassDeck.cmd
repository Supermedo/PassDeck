@echo off
rem Double-click to install PassDeck on your SteamOS device.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer\Install-PassDeck.ps1" %*
echo.
pause
