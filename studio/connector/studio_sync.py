"""Outbound-only bridge between the private Site and one existing Studio workspace."""
import argparse
import fcntl
import json
import os
import re
import sys
import termios
import time
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPRedirectHandler, Request
from uuid import UUID

import paid
import studio
from studio_controller import Controller
import studio_decisions as journal


class AccessDenied(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Site:
    def __init__(self, origin, token, secret):
        if not re.fullmatch(r"https://[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/?", origin):
            raise ValueError("Invalid Site origin")
        if not all(re.fullmatch(r"[!-~]{1,32768}", x) for x in (token, secret)):
            raise ValueError("Invalid credential")
        self.origin = origin.rstrip("/")
        self.token, self.secret = token, secret
        self.client = build_opener(NoRedirect())

    def post(self, path, body, mime="application/json"):
        request = Request(self.origin + path, data=body, method="POST",
                          headers={"Content-Type": mime, "Cache-Control": "no-store"})
        request.add_unredirected_header("OAI-Sites-Authorization", "Bearer " + self.token)
        request.add_unredirected_header("X-BookMaster-Sync", self.secret)
        try:
            with self.client.open(request, timeout=60) as response:
                if response.status != 200 or response.geturl() != request.full_url:
                    raise ValueError("Unexpected Site response")
                raw = response.read(65537)
        except HTTPError as exc:
            exc.close()
            if exc.code in (401, 403) or 300 <= exc.code < 400:
                raise AccessDenied from None
            raise
        if len(raw) > 65536:
            raise ValueError("Oversize Site response")
        data = json.loads(raw, object_pairs_hook=studio._unique)
        if not isinstance(data, dict) or data.get("ok") is not True:
            raise ValueError("Unconfirmed sync")
        return data


def claim(private, key):
    """Persist only the single-use command ID, before any effects are possible."""
    folder = private / "sync-commands"
    folder.mkdir(exist_ok=True, mode=0o700)
    directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fd = os.open(key, os.O_CREAT | os.O_WRONLY | os.O_EXCL | os.O_NOFOLLOW,
                         mode=0o600, dir_fd=directory)
        except FileExistsError:
            return False
        os.close(fd)
        os.fsync(directory)
        return True
    finally:
        os.close(directory)


def external_progress(root):
    """Only trust CLI progress while a real production process holds the lock."""
    folder = root / ".bookmaster"
    try:
        with (folder / "edition/edition.lock").open("rb") as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                progress = folder / "progress.json"
                if progress.is_file() and not progress.is_symlink():
                    row = json.loads(progress.read_text())
                    return {k: row[k] for k in ("phase", "page", "round", "updated") if k in row}
                return {}
    except FileNotFoundError:
        pass
    return None


class Sync:
    def __init__(self, controller, site, skip_assets=False):
        self.control, self.site = controller, site
        self.skip_assets = skip_assets
        self.sent = set()
        self.current = None
        self.ack, self.error = None, ""
        self.external = False

    def snapshot(self):
        ctrl = self.control
        with ctrl.lock:
            status = ctrl.state()
            if status["status"] != "running" and not status["pending"]:
                info = external_progress(ctrl.root)
                if info is not None:
                    self.external = True
                    if "steps" in status and info.get("updated"):
                        event = dict(time=info["updated"], phase=info.get("phase", "Working"),
                                     page=info.get("page", ctrl.through), round=info.get("round", 0))
                        if not ctrl.steps or ctrl.steps[-1] != event:
                            ctrl.steps = (ctrl.steps+[event])[-150:]
                            ctrl._store()
                            status["steps"] = list(ctrl.steps)
                    status.update(info, status="running", ready=False, authorized=False,
                                  message="Production is running in Codex. Progress is read-only.")
                elif self.external or journal.pending(ctrl.root):
                    # An independently started CLI job can finish during this session.
                    ctrl._refresh()
                    ctrl.authorized = False
                    ctrl.status = "waiting" if journal.pending(ctrl.root) else "paused"
                    ctrl.message = ("Review the checkpoint." if ctrl.status == "waiting" else
                                    "Production stopped. Saved work remains available. Check the last step and budget before resuming.")
                    ctrl._store()
                    self.external = False
                    self.current = None
                    status = ctrl.state()
            return status

    def upload(self, path):
        if path not in self.sent:
            stream, mime = studio._open(self.control.root, path)
            with stream:
                self.site.post("/sync/file" + path, stream.read(), mime)
            self.sent.add(path)

    def publish_files(self, state):
        if not self.skip_assets:
            for path in (*studio.ART, *(k for k in studio.ASSETS if k.startswith("/fonts/"))):
                self.upload(path)
        for version in state["exports"]:
            for key in ("pdf", "phone", "epub"):
                path = version.get(key)
                if path and studio.EXPORT.fullmatch(path):
                    self.upload(path)
        current = paid.digest([state["exports"], state["current"]])
        if self.current != current:
            data = self.control.knowledge("current")
            self.site.post("/sync/file/knowledge/current.json", paid.encode(data).encode())
            self.current = current
        if state["pending"]:
            key = state["pending"]["id"]
            if not re.fullmatch("[a-f0-9]{64}", key):
                raise ValueError("Invalid ticket")
            if key not in self.sent:
                data = self.control.knowledge(key)
                self.site.post("/sync/file/knowledge/" + key + ".json", paid.encode(data).encode())
                self.sent.add(key)

    def dispatch(self, command, revision):
        key = command.get("id")
        if not isinstance(key, str) or str(UUID(key)) != key:
            raise ValueError("Invalid command ID")
        self.ack = key
        self.error = "Unable to apply this action. Refresh and check the current decision."
        try:
            if not claim(self.control.private, key):
                self.error = "Already received. Check Studio history before making another choice."
                return
            if (self.external or command["revision"] != revision or
                    paid.digest(self.snapshot()) != revision):
                self.error = "The page changed. Refresh Studio before deciding."
                return
            raw = paid.encode(command["body"]).encode()
            if len(raw) > studio.MAX_BODY:
                return
            method, args = studio._command(command["path"], raw)
            created = command["created"]
            if type(created) is not int or created <= 0:
                return
            if method in ("start", "decide") and args[-1]:
                age = int(time.time() * 1000) - created
                # Reject stale permissions while allowing a few seconds of clock skew.
                if not -5000 <= age < 90000:
                    self.error = "Live permission expired. Review the current limits and confirm again."
                    return
            getattr(self.control, method)(*args)
            self.error = ""
        except Exception:
            # Never include a provider error, manuscript fragment or note in a diagnostic.
            return

    def tick(self, once=False):
        state = self.snapshot()
        self.publish_files(state)
        revision = paid.digest(state)
        packet = dict(state=state, revision=revision, ack=self.ack, error=self.error)
        reply = self.site.post("/sync", paid.encode(packet).encode())
        self.ack, self.error = None, ""
        if not once and reply.get("command") is not None:
            self.dispatch(reply["command"], revision)
            return True
        return False

    def run(self, once=False):
        synced = False
        while True:
            try:
                immediate = self.tick(once)
                if not synced:
                    print("Studio synchronized.", flush=True)
                synced = True
                if once:
                    return
                if immediate:
                    continue
            except AccessDenied:
                raise
            except (OSError, ValueError):
                if once:
                    raise
                if synced:
                    print("Sync unavailable. Waiting to reconnect.", flush=True)
                synced = False
            time.sleep(6)


def read_site():
    original = None
    if sys.stdin.isatty():
        original = termios.tcgetattr(sys.stdin)
        # Native service credentials can exceed the terminal's canonical line limit.
        quiet = termios.tcgetattr(sys.stdin)
        quiet[3] &= ~(termios.ECHO | termios.ECHONL | termios.ICANON)
        quiet[6][termios.VMIN] = 1
        quiet[6][termios.VTIME] = 0
        termios.tcsetattr(sys.stdin, termios.TCSANOW, quiet)
    try:
        print("Ready for Studio sync JSON on stdin (input is hidden).", flush=True)
        return Site(**json.loads(sys.stdin.readline(), object_pairs_hook=studio._unique))
    finally:
        if original is not None:
            termios.tcsetattr(sys.stdin, termios.TCSANOW, original)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true", help="Publish one snapshot without applying commands")
    parser.add_argument("--skip-assets", action="store_true", help="Reuse previously uploaded fonts and artwork")
    options = parser.parse_args()
    site = read_site()
    control = Controller(studio.ROOT)
    try:
        Sync(control, site, options.skip_assets).run(options.once)
    finally:
        control.close()


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main()
    except KeyboardInterrupt:
        pass
    except AccessDenied:
        sys.exit("Site access unavailable. Check the private Site and renew service access.")
    except HTTPError as exc:
        sys.exit(f"Sync stopped at HTTP {exc.code}. Check the Site endpoint.")
    except Exception:
        sys.exit("Sync stopped. Check the Site connection and ensure no other Studio instance is active.")
