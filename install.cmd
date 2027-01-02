@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
python -I -B -X utf8 "%~dp0native\install.py"
if errorlevel 1 goto failed
pause
exit /b 0

:failed
echo Setup failed. Check the error above, extract the entire ZIP and use Python 3.10+.
pause
exit /b 1
