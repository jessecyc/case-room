"""python -m caseroom: start the Case Room server on this computer."""

import socket
import sys

import uvicorn

from .config import HOST, PORT


def main() -> None:
    # Chinese messages must not crash the server when the console or a log file uses another encoding.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    with socket.socket() as probe:
        try:
            probe.bind((HOST, PORT))
        except OSError:
            print(f"\n  連接埠 {PORT} 已經被其他程式使用。可能 Case Room 已經在執行中，或在 .env 加一行 PORT=3300 換一個連接埠。\n", flush=True)
            sys.exit(76)  # the launcher knows this one
    uvicorn.run("caseroom.app:app", host=HOST, port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
