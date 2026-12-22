import os, re, signal, sys, time

LOOP_CALLS = {'7', '271', '232', '281', '441'}
FONT = re.compile(r'^\S+ \S+ \S+ ([0-9a-f]+):([0-9a-f]+) (\d+)\s+(/usr/share/fonts/.*)$', re.M)
SHORT_TURN_NS = 5_000_000


class Follower:
    def __init__(self, say):
        self.say = say
        self.turn = self.blocked = None
        self.font = None

    def step(self, now, state, call, font):
        in_loop = call in LOOP_CALLS
        if in_loop:
            if self.turn is not None and now - self.turn > SHORT_TURN_NS:
                self.say(f'T {now} {now - self.turn}')
            self.turn = None
        elif self.turn is None:
            self.turn = now
        if state == 'D':
            if self.blocked is None:
                self.blocked, self.font = now, None
            self.font = self.font or font()
        elif self.blocked is not None:
            took = now - self.blocked
            self.say(f'D {now} {took}')
            if self.font:
                major, minor, inode, path = self.font
                self.say(f'F {now} {took} {int(major, 16) * 2 ** 20 + int(minor, 16)} {inode} {os.path.basename(path)}')
            self.blocked = None


def main():
    pid = int(sys.argv[1])
    lines = []
    follower = Follower(lines.append)
    going = [True]
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: going.__setitem__(0, False))

    def read(name):
        with open(f'/proc/{pid}/{name}') as file:
            return file.read()

    def font():
        found = FONT.findall(read('maps'))
        return found[-1] if found else None

    print('READY', flush=True)
    flushed = time.monotonic()
    while going[0]:
        try:
            state = read('stat').rpartition(')')[2].split()[0]
            call = read(f'task/{pid}/syscall').split(' ', 1)[0].strip()
            follower.step(time.monotonic_ns(), state, call, font)
        except (OSError, IndexError):
            break
        if time.monotonic() - flushed > 0.25 and lines:
            print('\n'.join(lines), flush=True)
            lines.clear()
            flushed = time.monotonic()
        time.sleep(0.001)
    if lines:
        print('\n'.join(lines), flush=True)


if __name__ == '__main__':
    main()
