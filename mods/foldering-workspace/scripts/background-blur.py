#!/usr/bin/env python3
"""Adjust only Herdr's backdrop blur; leave transparency and terminal paint alone.

Herdr 0.1.16 uses the same WindowServer call with a fixed radius of 50 on
macOS 26+. This softens it to RADIUS while the foldering-workspace layout shows.
"""
import ctypes
import json
import os
import shutil
from pathlib import Path
import plistlib
import subprocess
import sys
import time


RADIUS = 12  # Herdr draws 50; 0 turns the blur off.


def apply(radius):
    cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    cg.CGSMainConnectionID.restype = ctypes.c_uint32
    cg.CGWindowListCopyWindowInfo.argtypes = [ctypes.c_uint32, ctypes.c_uint32]
    cg.CGWindowListCopyWindowInfo.restype = ctypes.c_void_p
    cg.CGSSetWindowBackgroundBlurRadius.argtypes = [ctypes.c_uint32, ctypes.c_long, ctypes.c_long]
    cg.CGSSetWindowBackgroundBlurRadius.restype = ctypes.c_int
    cf.CFPropertyListCreateData.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_long,
                                         ctypes.c_ulong, ctypes.c_void_p]
    cf.CFPropertyListCreateData.restype = ctypes.c_void_p
    cf.CFDataGetLength.argtypes = [ctypes.c_void_p]
    cf.CFDataGetLength.restype = ctypes.c_long
    cf.CFDataGetBytePtr.argtypes = [ctypes.c_void_p]
    cf.CFDataGetBytePtr.restype = ctypes.c_void_p
    cf.CFRelease.argtypes = [ctypes.c_void_p]
    connection = cg.CGSMainConnectionID()
    windows = cg.CGWindowListCopyWindowInfo(1, 0)
    if not windows:
        raise RuntimeError('Herdr 창 정보를 읽지 못했습니다.')
    data = None
    try:
        data = cf.CFPropertyListCreateData(None, windows, 100, 0, None)
        if not data:
            raise RuntimeError('Herdr 창 정보를 변환하지 못했습니다.')
        info = plistlib.loads(ctypes.string_at(cf.CFDataGetBytePtr(data), cf.CFDataGetLength(data)))
        changed = []
        for window in info:
            if window.get('kCGWindowOwnerName') != 'Herdr' or window.get('kCGWindowLayer') != 0:
                continue
            number = window['kCGWindowNumber']
            error = cg.CGSSetWindowBackgroundBlurRadius(connection, number, radius)
            if error:
                raise RuntimeError(f'Herdr 배경 블러를 적용하지 못했습니다: {error}')
            changed.append(number)
        return changed
    finally:
        if data:
            cf.CFRelease(data)
        cf.CFRelease(windows)


if __name__ == '__main__':
    try:
        root = Path(os.environ.get('HERDR_APP_HOME') or Path.home() / '.config/herdr-app')
        radius = RADIUS
        if not isinstance(radius, int) or not 0 <= radius <= 50:
            raise ValueError('배경 블러는 0부터 50 사이의 정수여야 합니다.')
        # The existing startup repaint helper briefly switches layouts first.
        if '--startup' in sys.argv:
            time.sleep(2)
        status = json.loads(subprocess.check_output(
            [shutil.which('herdr-app') or str(Path.home() / '.local/bin/herdr-app'), 'status'], text=True, timeout=8))
        layout = json.loads((root / 'layouts/foldering-workspace.json').read_text())
        if status.get('layout') == 'foldering-workspace' and layout.get('window_blur') is True:
            print(json.dumps({'radius': radius, 'windows': apply(radius)}))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
