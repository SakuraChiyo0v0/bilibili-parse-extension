@echo off
cd /d "%~dp0"
python -I setup.py %*
pause
