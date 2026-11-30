#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

static void append_quoted_arg(wchar_t *dst, size_t dst_cap, const wchar_t *arg) {
    size_t len = wcslen(dst);
    if (len + 3 >= dst_cap) return;
    if (len > 0) {
        dst[len++] = L' ';
    }
    dst[len++] = L'"';
    size_t i = 0;
    while (arg[i] != L'\0' && len + 4 < dst_cap) {
        size_t backslashes = 0;
        while (arg[i] == L'\\') {
            backslashes++;
            i++;
        }
        if (arg[i] == L'\0') {
            for (size_t b = 0; b < backslashes * 2 && len + 2 < dst_cap; b++) {
                dst[len++] = L'\\';
            }
            break;
        } else if (arg[i] == L'"') {
            for (size_t b = 0; b < backslashes * 2 + 1 && len + 3 < dst_cap; b++) {
                dst[len++] = L'\\';
            }
            dst[len++] = L'"';
            i++;
        } else {
            for (size_t b = 0; b < backslashes && len + 3 < dst_cap; b++) {
                dst[len++] = L'\\';
            }
            dst[len++] = arg[i++];
        }
    }
    if (len + 1 < dst_cap) {
        dst[len++] = L'"';
    }
    dst[len] = L'\0';
}

int wmain(int argc, wchar_t **argv) {
    wchar_t exe_path[32768];
    DWORD path_len = GetModuleFileNameW(NULL, exe_path, 32768);
    if (path_len == 0 || path_len >= 32768) {
        fwprintf(stderr, L"Failed to determine Muzak.exe path.\n");
        return 1;
    }

    wchar_t *last_sep = wcsrchr(exe_path, L'\\');
    if (last_sep != NULL) {
        *last_sep = L'\0';
    }

    SetEnvironmentVariableW(L"MUZAK_BUNDLE_DIR", exe_path);

    wchar_t node_path[32768];
    wchar_t launcher_path[32768];
    _snwprintf(node_path, 32767, L"%s\\runtime\\node.exe", exe_path);
    node_path[32767] = L'\0';
    _snwprintf(launcher_path, 32767, L"%s\\bot\\dist\\standalone\\launcher.js", exe_path);
    launcher_path[32767] = L'\0';

    static wchar_t cmdline[32768];
    cmdline[0] = L'\0';
    append_quoted_arg(cmdline, 32768, node_path);
    append_quoted_arg(cmdline, 32768, launcher_path);
    for (int i = 1; i < argc; i++) {
        append_quoted_arg(cmdline, 32768, argv[i]);
    }

    HANDLE job = CreateJobObjectW(NULL, NULL);
    if (job != NULL) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli;
        ZeroMemory(&jeli, sizeof(jeli));
        jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
    }

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));

    DWORD flags = job != NULL ? CREATE_SUSPENDED : 0;
    if (!CreateProcessW(
            node_path,
            cmdline,
            NULL,
            NULL,
            TRUE,
            flags,
            NULL,
            exe_path,
            &si,
            &pi)) {
        fwprintf(stderr, L"Failed to launch Muzak runtime (error %lu).\n", GetLastError());
        if (job != NULL) CloseHandle(job);
        return 1;
    }

    if (job != NULL) {
        AssignProcessToJobObject(job, pi.hProcess);
        ResumeThread(pi.hThread);
    }
    CloseHandle(pi.hThread);

    WaitForSingleObject(pi.hProcess, INFINITE);

    DWORD exit_code = 0;
    GetExitCodeProcess(pi.hProcess, &exit_code);
    CloseHandle(pi.hProcess);
    if (job != NULL) {
        CloseHandle(job);
    }

    return (int)exit_code;
}
