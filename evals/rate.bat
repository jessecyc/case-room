@echo off
rem Opens the page for scoring interviews by hand. Close this window to stop.
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  echo Python environment not found. See evals\README.md, "Setting up".
  pause
  exit /b 1
)
.venv\Scripts\python.exe -m caseroom_evals rate
pause
