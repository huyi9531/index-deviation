@echo off
rem Build the floating window. No MSBuild / dotnet SDK needed.
rem Usage: build.cmd          -> IndexFloat.exe
rem        build.cmd --run    -> build then launch
setlocal
set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" goto nocsc

"%CSC%" /nologo /target:winexe /optimize+ /unsafe /win32icon:IndexFloat.ico /resource:Logo.png /out:IndexFloat.exe /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll Program.cs FloatForm.cs Json.cs SelfTest.cs Models.cs ApiClient.cs AppState.cs AutoStart.cs EventTracker.cs Motion.cs
if errorlevel 1 goto failed
echo [ok] IndexFloat.exe
if /i "%~1"=="--run" start "" IndexFloat.exe
goto :eof

:nocsc
echo [x] csc.exe not found: %CSC%
exit /b 1

:failed
echo [x] compile failed
exit /b 1
