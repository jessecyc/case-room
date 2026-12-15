"""python -m caseroom: start the Case Room server on this computer."""

import errno
import socket
import sys

import uvicorn

from .config import HOST, PORT


def main() -> None:
    # Chinese messages must not crash the server when the console or a log file uses another encoding.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    with socket.socket(socket.AF_INET6 if ":" in HOST else socket.AF_INET) as probe:
        if probe.family == socket.AF_INET6:
            probe.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)  # as uvicorn does: IPv4 is another port
        if sys.platform != "win32":
            # After an in-app update, connections from the old server linger for a minute. They do not
            # block uvicorn, so they must not look like a port in use here. (On Windows this option
            # means something else: sharing a port that really is in use.)
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((HOST, PORT))
        except OSError as e:
            if e.errno != errno.EADDRINUSE:
                raise  # something else is wrong: the launcher then tries the Node backend
            print(f"\n  連接埠 {PORT} 已經被其他程式使用。可能 Case Room 已經在執行中，或在 .env 加一行 PORT=3300 換一個連接埠。\n", flush=True)
            sys.exit(76)  # the launcher knows this one
    uvicorn.run("caseroom.app:app", host=HOST, port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
