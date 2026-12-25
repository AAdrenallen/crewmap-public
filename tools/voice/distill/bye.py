"""Ends a GPU script at once. On Windows ROCm can hang for ever while its libraries unload, also under os._exit."""
import ctypes
import os
import sys


def bye(code=0):
    sys.stdout.flush(); sys.stderr.flush()
    if os.name == "nt":
        k = ctypes.WinDLL("kernel32"); k.GetCurrentProcess.restype = ctypes.c_void_p; k.TerminateProcess(ctypes.c_void_p(k.GetCurrentProcess()), code)
    os._exit(code)
