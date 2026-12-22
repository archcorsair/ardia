import mmap, os, signal, sys, time

files = sys.argv[1:]
os.kill(os.getpid(), signal.SIGSTOP)
time.sleep(0.3)
for name in files:
    with open(name, 'rb') as file:
        view = mmap.mmap(file.fileno(), 0, prot=mmap.PROT_READ)
        view.madvise(mmap.MADV_RANDOM)
        view[0]
        view[len(view) // 2]
        view.close()
time.sleep(0.3)
