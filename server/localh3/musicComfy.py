"""Run the configured H3 installation in a private, ephemeral loopback process."""
import hmac
import os
import runpy
import sys
import threading
import time

from aiohttp import web


def main():
    # The only IPC is a key on stdin and the assigned port on stdout. Keep both
    # out of argv, logs, the workspace database, children and model metadata.
    key = sys.stdin.buffer.readline(66).strip()
    if len(key) != 64:
        raise SystemExit(2)
    parent = os.dup(sys.stdin.fileno())
    report = os.dup(sys.stdout.fileno())
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    last = time.monotonic()

    def watch_parent():
        try:
            if os.name == "nt":
                # A blocking CRT read holds a descriptor lock needed when
                # NumPy loads its native module under PyTorch on Windows.
                # Peek at the pipe instead. Disconnect raises BrokenPipeError.
                import _winapi
                import msvcrt
                handle = msvcrt.get_osfhandle(parent)
                while True:
                    _winapi.PeekNamedPipe(handle, 0)
                    time.sleep(0.4)
            else:
                os.read(parent, 1)
        finally:
            os._exit(0)

    def idle():
        # The job clients poll while active. Never leave weights resident
        # indefinitely when a user finishes or abandons a local job.
        while True:
            time.sleep(30)
            if time.monotonic() - last > 600:
                os._exit(0)

    threading.Thread(target=watch_parent, daemon=True).start()
    threading.Thread(target=idle, daemon=True).start()

    @web.middleware
    async def gate(request, handler):
        nonlocal last
        if (request.remote != "127.0.0.1" or "Origin" in request.headers or
                not hmac.compare_digest(request.headers.get("X-LaserLab", "").encode(), key)):
            raise web.HTTPForbidden()
        last = time.monotonic()
        return await handler(request)

    # Install the guard before the aiohttp application is frozen. Refuse to
    # open any socket if a different Comfy version bypasses that hook.
    class Runner(web.AppRunner):
        def __init__(self, app, *args, **kwargs):
            app.middlewares.insert(0, gate)
            super().__init__(app, *args, **kwargs)

    class Loopback(web.TCPSite):
        async def start(self):
            nonlocal last
            if (self._host != "127.0.0.1" or self._port != 0 or
                    gate not in self._runner.app.middlewares):
                raise RuntimeError("Expected a private local ComfyUI listener")
            await super().start()
            host, port = self._server.sockets[0].getsockname()[:2]
            if host != "127.0.0.1" or not port:
                os._exit(2)
            last = time.monotonic()
            os.write(report, (str(port) + "\n").encode("ascii"))
            os.close(report)

    web.AppRunner = Runner
    web.TCPSite = Loopback
    sys.path.insert(0, os.getcwd())
    runpy.run_path(os.path.abspath("main.py"), run_name="__main__")


if __name__ == "__main__":
    main()
