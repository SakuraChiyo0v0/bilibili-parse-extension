@echo off
cd /d "%~dp0"
python -I -B setup_update.py %*
pause
