"""Prints the name of its desktop. Opens a window there, unless its arguments have that name."""

import ctypes
import sys


def main() -> None:
    if sys.platform != "win32":
        return
    kernel32, user32 = ctypes.WinDLL("kernel32"), ctypes.WinDLL("user32")
    user32.GetThreadDesktop.restype = ctypes.c_void_p
    user32.CreateWindowExW.restype = ctypes.c_void_p

    def desktop_of(thread: int) -> str:
        name = ctypes.create_unicode_buffer(256)
        desktop = ctypes.c_void_p(user32.GetThreadDesktop(thread))
        user32.GetUserObjectInformationW(desktop, 2, name, ctypes.sizeof(name), None)
        return str(name.value)

    here = desktop_of(kernel32.GetCurrentThreadId())
    # A launcher that does not work must not open a window on the user's desktop.
    if here in sys.argv or not sys.argv[1:]:
        print(here)
        return
    visible = 0x10000000
    place = (0, 0, 100, 100)
    window = ctypes.c_void_p(
        user32.CreateWindowExW(0, "STATIC", "test", visible, *place, None, None, None, None)
    )
    shown = bool(user32.IsWindowVisible(window))
    print(desktop_of(user32.GetWindowThreadProcessId(window, None)), "visible" if shown else "")


if __name__ == "__main__":
    main()
