@echo off
setlocal
cd /d "%~dp0"

git status --short --branch
if errorlevel 1 goto failed

set "branch="
for /f "delims=" %%B in ('git branch --show-current') do set "branch=%%B"
if not "%branch%"=="main" goto wrong_branch

set "changes="
for /f "delims=" %%S in ('git status --porcelain') do set "changes=yes"
if not defined changes goto push

set "GIT_MESSAGE="
set /p "GIT_MESSAGE=Describe the update: "
if not defined GIT_MESSAGE set "GIT_MESSAGE=Update reference website"
choice /c YN /m "Commit and push all changes shown above"
if errorlevel 2 goto cancelled

git add -A
if errorlevel 1 goto failed
powershell.exe -NoProfile -Command "$env:GIT_MESSAGE | git commit -F -; exit $LASTEXITCODE"
if errorlevel 1 goto failed
goto send

:push
echo No file changes. Existing local commits can still be pushed.
choice /c YN /m "Push main to GitHub"
if errorlevel 2 goto cancelled

:send
git push origin main
if errorlevel 1 goto failed
echo GitHub push complete. Check Cloudflare for the deployment result.
pause
exit /b 0

:wrong_branch
echo Switch to main before running this script.
goto failed

:cancelled
echo Cancelled. No changes were sent.
pause
exit /b 0

:failed
echo Git stopped. Read the message above.
pause
exit /b 1
