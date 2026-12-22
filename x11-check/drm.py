import array, ctypes, fcntl, glob, os, struct, sys

RES, CONNECTOR, MODE, CRTC = "<4Q8I", "<4Q12I", "<I10H3I32s", "<Q7I68s"
assert [struct.calcsize(f) for f in (RES, CONNECTOR, MODE, CRTC)] == [64, 80, 68, 104]


def ask(fd, number, layout, *values):
    data = bytearray(struct.pack(layout, *values))
    fcntl.ioctl(fd, 3 << 30 | len(data) << 16 | ord("d") << 8 | number, data)
    return struct.unpack(layout, data)


def ids(count):
    held = array.array("I", [0] * max(count, 1))
    return held, held.buffer_info()[0]


def driver(fd):
    name = ctypes.create_string_buffer(64)
    ask(fd, 0x00, "<4i6Q", 0, 0, 0, 0, 63, ctypes.addressof(name), 0, 0, 0, 0)
    return name.value.decode()


def set_mode(fd):
    found = ask(fd, 0xA0, RES, *[0] * 12)
    crtcs, crtcs_at = ids(found[5])
    connectors, connectors_at = ids(found[6])
    ask(fd, 0xA0, RES, 0, crtcs_at, connectors_at, 0, 0, found[5], found[6], 0, 0, 0, 0, 0)
    print(f"  {found[5]} display controllers, {found[6]} outputs")
    result = "no connected output with a mode"
    for connector in connectors[: found[6]]:
        seen = ask(fd, 0xA7, CONNECTOR, *[0] * 8, connector, *[0] * 7)
        print(f"  output {connector}: {'connected' if seen[11] == 1 else 'not connected'}, {seen[4]} modes")
        if seen[11] != 1 or not seen[4] or not found[5]:
            continue
        modes = ctypes.create_string_buffer(68 * seen[4])
        ask(fd, 0xA7, CONNECTOR, 0, ctypes.addressof(modes), 0, 0, seen[4], 0, 0, 0, connector, *[0] * 7)
        mode = modes.raw[:68]
        parts = struct.unpack(MODE, mode)
        width, height = parts[1], parts[6]
        buffer = ask(fd, 0xB2, "<6IQ", height, width, 32, 0, 0, 0, 0)
        frame = ask(fd, 0xAE, "<7I", 0, width, height, buffer[5], 32, 24, buffer[4])
        chosen, chosen_at = ids(1)
        chosen[0] = connector
        for crtc in crtcs[: found[5]]:
            try:
                ask(fd, 0xA2, CRTC, chosen_at, 1, crtc, frame[0], 0, 0, 0, 1, mode)
                return f"YES, {width}x{height} on output {connector}"
            except OSError as error:
                result = f"refused: {error.strerror}"
    return result


devices = sorted(glob.glob("/dev/dri/card*"))
print(f"{sys.argv[1]}: {', '.join(sorted(os.listdir('/dev/dri'))) if os.path.isdir('/dev/dri') else 'no /dev/dri'}")
for path in devices:
    try:
        fd = os.open(path, os.O_RDWR)
        print(f"{path}: driver {driver(fd)}")
        print(f"{path}: can set a display mode: {set_mode(fd)}")
        os.close(fd)
    except OSError as error:
        print(f"{path}: can set a display mode: no, {error.strerror}")
