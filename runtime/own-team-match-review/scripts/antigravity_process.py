"""Bound Antigravity's process shutdown after its headless response is saved."""

from contextlib import suppress
import json
import os
import signal
import subprocess
import time


TERMINAL_STATUSES = {'SUCCESS', 'ERROR', 'CANCELED', 'INTERRUPTED', 'INVALID', 'WAITING'}


def read_response(path):
    try:
        payload = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


def _stop_group(process):
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        pass
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    process.wait(timeout=5)


def _interrupt(_signum, _frame):
    raise KeyboardInterrupt


def run_headless(command, cwd, events, errors, *, shutdown_grace=15,
                 response_reader=read_response, timeout=None):
    """Return the real exit code and whether we reaped the CLI after a terminal response."""
    previous_handler = signal.signal(signal.SIGTERM, _interrupt)
    process = None
    deadline = None if timeout is None else time.monotonic() + timeout
    try:
        with events.open('w') as stdout, errors.open('w') as stderr:
            process = subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL,
                                       stdout=stdout, stderr=stderr, start_new_session=True)
            while True:
                try:
                    return process.wait(timeout=1), False
                except subprocess.TimeoutExpired:
                    if deadline is not None and time.monotonic() >= deadline:
                        raise subprocess.TimeoutExpired(command[:1], timeout)
                    payload = response_reader(events)
                    if not payload or payload.get('status') not in TERMINAL_STATUSES:
                        continue
                try:
                    return process.wait(timeout=shutdown_grace), False
                except subprocess.TimeoutExpired:
                    _stop_group(process)
                    return process.returncode, True
    except BaseException:
        if process is not None and process.poll() is None:
            _stop_group(process)
        raise
    finally:
        signal.signal(signal.SIGTERM, previous_handler)
