@echo off
REM ==========================================================================
REM  RUN ALL AI SERVICES  --  MediCare Hub / DoAn Tot Nghiep
REM  Chay dong thoi ca 2 module AI trong 2 cua so terminal rieng:
REM    1) AI_SERVICES/RECOMMEND_SYSTEM   -> http://127.0.0.1:8000  (CDSS + chatbot)
REM    2) AI_SERVICES/AI_SERVICE_chatbot -> http://127.0.0.1:8001  (chatbot don lap)
REM
REM  Cach dung: double-click file nay trong Explorer.
REM  Tat: dong tab cmd cua tung service, hoac dong ca 2 cua so.
REM ==========================================================================

setlocal

REM ---------- Duong dan (tu gan nhat, khong can sua khi copy sang may khac) ------
set "ROOT=%~dp0"
set "RECOMMEND_DIR=%ROOT%RECOMMEND_SYSTEM"
set "CHATBOT_DIR=%ROOT%AI_SERVICE_chatbot\AI_SERVICE"

set "RECOMMEND_PY=%RECOMMEND_DIR%\.venv\Scripts\python.exe"
set "CHATBOT_PY=%CHATBOT_DIR%\.venv\Scripts\python.exe"

set "PORT_RECOMMEND=8000"
set "PORT_CHATBOT=8001"

REM ---------- Kiem tra moi truong truoc khi chay ---------------------------------
echo ============================================================
echo   AI SERVICES - MediCare Hub
echo ============================================================
echo.

if not exist "%RECOMMEND_PY%" (
    echo [LOI] Khong tim thay Python cua RECOMMEND_SYSTEM:
    echo        %RECOMMEND_PY%
    echo        Hay chay trong %RECOMMEND_DIR%:
    echo        python -m venv .venv
    echo        .venv\Scripts\pip install -r requirements.txt
    echo.
    pause
    exit /b 1
)

if not exist "%CHATBOT_PY%" (
    echo [LOI] Khong tim thay Python cua AI_SERVICE_chatbot:
    echo        %CHATBOT_PY%
    echo        Hay chay trong %CHATBOT_DIR%:
    echo        python -m venv .venv
    echo        .venv\Scripts\pip install -r requirements.txt
    echo.
    pause
    exit /b 1
)

REM ---------- Khoi dong 2 service trong 2 cua so rieng -------------------------
REM  Khong dung dau nhay long nhau: dung /D de chuyen thu muc va goi
REM  python bang duong dan tuong doi de tranh loi "volume label syntax".

echo [1/2] RECOMMEND_SYSTEM   -> http://127.0.0.1:%PORT_RECOMMEND%
start "AI - RECOMMEND_SYSTEM :%PORT_RECOMMEND%" /D "%RECOMMEND_DIR%" cmd /k "chcp 65001 >nul && .venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port %PORT_RECOMMEND%"

echo [2/2] AI_SERVICE_chatbot -> http://127.0.0.1:%PORT_CHATBOT%
start "AI - AI_SERVICE_chatbot :%PORT_CHATBOT%" /D "%CHATBOT_DIR%" cmd /k "chcp 65001 >nul && .venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port %PORT_CHATBOT%"

echo.
echo ============================================================
echo   Da lenh moi cua 2 service. Moi service can ~5-10 giay
echo   de nap model AI truoc khi san sang.
echo.
echo     RECOMMEND_SYSTEM   : http://127.0.0.1:%PORT_RECOMMEND%
echo                         http://127.0.0.1:%PORT_RECOMMEND%/docs
echo     AI_SERVICE_chatbot : http://127.0.0.1:%PORT_CHATBOT%
echo.
echo   Backend .env tro toi AI_SERVICE_URL=http://localhost:%PORT_RECOMMEND%
echo ============================================================
echo.
echo Nhan phim bat ky de dong cua so launcher nay (2 service van chay).
pause >nul
endlocal
exit /b 0
