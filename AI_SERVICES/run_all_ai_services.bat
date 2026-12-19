@echo off
REM ==========================================================================
REM  RUN ALL AI SERVICES  --  MediCare Hub / DoAn Tot Nghiep
REM  Chay dong thoi 2 module AI (moi module mot cua so rieng):
REM    RECOMMEND_SYSTEM   -> http://127.0.0.1:8000  (CDSS + goi y thuoc)
REM    AI_SERVICE_chatbot -> http://127.0.0.1:8001  (chatbot)
REM  Cach dung: double-click file nay hoac chay: .\run_all_ai_services.bat
REM ==========================================================================
setlocal EnableExtensions

set "ROOT=%~dp0"
set "RECOMMEND_DIR=%ROOT%RECOMMEND_SYSTEM"
set "CHATBOT_DIR=%ROOT%AI_SERVICE_chatbot\AI_SERVICE"
set "PORT_RECOMMEND=8000"
set "PORT_CHATBOT=8001"

REM ----- Kiem tra venv -----
if not exist "%RECOMMEND_DIR%\.venv\Scripts\python.exe" (
  echo [LOI] Thieu Python venv cua RECOMMEND_SYSTEM
  echo        %RECOMMEND_DIR%\.venv\Scripts\python.exe
  pause
  exit /b 1
)
if not exist "%CHATBOT_DIR%\.venv\Scripts\python.exe" (
  echo [LOI] Thieu Python venv cua AI_SERVICE_chatbot
  echo        %CHATBOT_DIR%\.venv\Scripts\python.exe
  pause
  exit /b 1
)

REM ----- Tat cac uvicorn cu de tranh chay nhieu ban / chiem cong -----
for %%P in (%PORT_RECOMMEND%,%PORT_CHATBOT%) do (
  for /f "tokens=5" %%A in ('netstat -ano ^| findstr ":%%P " ^| findstr LISTENING') do (
    echo Dang tat process cu chiem cong %%P ^(PID %%A^)
    taskkill /F /PID %%A >nul 2>&1
  )
)
timeout /t 2 /nobreak >nul

echo.
echo ============================================================
echo   AI SERVICES - MediCare Hub
echo ============================================================
echo.

REM ----- Launch: title KHONG co dau ':' (nguyen nhan loi volume label) -----
start "AI RECOMMEND SYSTEM port %PORT_RECOMMEND%" /D "%RECOMMEND_DIR%" cmd /k "chcp 65001>nul && .venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port %PORT_RECOMMEND%"
start "AI CHATBOT SERVICE port %PORT_CHATBOT%" /D "%CHATBOT_DIR%" cmd /k "chcp 65001>nul && .venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port %PORT_CHATBOT%"

echo   RECOMMEND_SYSTEM   : http://127.0.0.1:%PORT_RECOMMEND%
echo   AI_SERVICE_chatbot : http://127.0.0.1:%PORT_CHATBOT%
echo   Dang nap model... doi ~5-10 giay.
echo.
pause
endlocal
exit /b 0
