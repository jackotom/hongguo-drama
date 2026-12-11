@echo off
rem 9.1 official release.
rem Hongguo Drama 9.1 official release - version metadata: package.json
title ����̾������� - ����ģʽ
cd /d "%~dp0"

echo ============================================
echo  ����̾������� - ����ģʽ
echo  ������ React ���������� + Electron ����
echo ============================================
echo.

if not exist node_modules (
    echo �״����У����ڰ�װ���������Ժ�...
    call npm install
)

call npm run dev

