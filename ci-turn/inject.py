import ctypes, sys, time
sys.path.insert(0, 'scripts/linux')
import x11_click as x
def fake(xlib, xtst, display):
    print('ready', flush=True)
    for line in sys.stdin:
        kind, *rest = line.split()
        if kind == 'key':
            code = xlib.XKeysymToKeycode(display, xlib.XStringToKeysym(rest[0].encode()))
            steps = [lambda: xtst.XTestFakeKeyEvent(display, code, 1, 0), lambda: xtst.XTestFakeKeyEvent(display, code, 0, 0)]
        else:
            xtst.XTestFakeMotionEvent(display, xlib.XDefaultScreen(display), int(rest[0]), int(rest[1]), 0)
            steps = [lambda: xtst.XTestFakeButtonEvent(display, 1, 1, 0), lambda: xtst.XTestFakeButtonEvent(display, 1, 0, 0)]
        at = time.time_ns() // 1000
        for step in steps:
            step()
        xlib.XSync(display, 0)
        print(kind, at, flush=True)
x.send(sys.argv[1], fake)
