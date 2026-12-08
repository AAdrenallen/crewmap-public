@echo off
"C:\Program Files\Git\bin\bash.exe" -c "bash .launch/run-maestro.sh 2>&1 | tee .launch/maestro.log"
pause
