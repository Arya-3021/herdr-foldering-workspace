#!/usr/bin/env python3
"""Move a live pane through the core's versioned layout API, without PTY input."""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid


class RpcError(RuntimeError):
    def __init__(self, error):
        super().__init__(error.get("message", str(error)))
        self.kind = error.get("data", {}).get("kind")


def rpc(method, **params):
    request = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    process = subprocess.run(["hc", "connect"], input=json.dumps(request) + "\n",
                             text=True, capture_output=True, timeout=12)
    for line in process.stdout.splitlines():
        result = json.loads(line)
        if result.get("id") == 1:
            if "error" in result:
                raise RpcError(result["error"])
            return result["result"]
    raise RuntimeError(process.stderr.strip() or "세션 연결 정보를 읽지 못했습니다.")


def blocks(node):
    if node.get("type") == "block":
        yield node
    for child in node.get("children", []):
        yield from blocks(child)


def detach(node, pane):
    if node.get("id") == pane:
        return None
    if "children" in node:
        node["children"] = [kept for child in node["children"]
                            if (kept := detach(child, pane)) is not None]
        if not node["children"]:
            return None
    return node


def move(args):
    machine = args.get("machine") or None
    local = lambda value: value.removeprefix(machine + "/") if machine else value
    source_id, pane_id = map(local, [args["source"], args["pane"]])
    target_id = local(args['target']) if args.get('target') else 'sp' + uuid.uuid4().hex
    target_address = (machine + '/' if machine else '') + target_id
    if source_id == target_id:
        raise RuntimeError("이미 이 폴더에 있는 세션입니다.")
    terminal = args["terminal"]
    label_before = None
    committed = False
    try:
        for attempt in range(6):
            before = rpc("doc.get", name="herdr-app", on=machine)
            document = copy.deepcopy(before["value"])
            source = next((s for s in document["spaces"] if s["id"] == source_id), None)
            target = next((s for s in document["spaces"] if s["id"] == target_id), None)
            if not source:
                raise RuntimeError("이동할 폴더가 닫혔습니다. 다시 선택해 주세요.")
            if not target and args.get('ungrouped'):
                target = {'id':target_id, 'name':'워크스페이스', 'folder':source.get('folder', str(Path.home())), 'tabs':[]}
                document['spaces'].append(target)
            if not target:
                raise RuntimeError("이동할 폴더가 닫혔습니다. 다시 선택해 주세요.")
            tab = next((t for t in source["tabs"]
                        if any(b["id"] == pane_id for b in blocks(t["root"]))), None)
            if not tab:
                raise RuntimeError("이 세션은 이미 다른 곳으로 이동되었거나 닫혔습니다.")
            pane = next(b for b in blocks(tab["root"]) if b["id"] == pane_id)
            if pane.get("content", {}).get("terminal") != local(terminal):
                raise RuntimeError("세션 연결이 변경되었습니다. 다시 선택해 주세요.")
            if len(list(blocks(tab["root"]))) == 1:
                source["tabs"].remove(tab)
                moved = tab
            else:
                moved = {"id": "tb" + uuid.uuid4().hex, "name": tab.get("name", ""),
                         "root": {"id": "row" + uuid.uuid4().hex, "type": "row",
                                  "children": [copy.deepcopy(pane)]}}
                tab["root"] = detach(tab["root"], pane_id)
            target["tabs"].append(moved)
            if not source["tabs"]:
                document["spaces"].remove(source)
            if label_before is None:
                # Existing panes are not re-adopted on a label change. Commit the
                # document next, and restore these labels if its CAS fails.
                label_before = {"herdr.space": source_id, "herdr.tab": tab["id"]}
                backup_dir = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app")) / "backups/session-moves"
                backup_dir.mkdir(parents=True, exist_ok=True)
                backup = backup_dir / (time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:8] + ".json")
                backup.write_text(json.dumps({"document": before, "terminal": terminal,
                                             "labels": label_before}, ensure_ascii=False))
                backup.chmod(0o600)
            rpc("terminal.label", terminal=terminal,
                labels={"herdr.space": target_id, "herdr.tab": moved["id"]})
            try:
                rpc("doc.set", name="herdr-app", on=machine,
                    version=before["version"], value=document)
                committed = True
                break
            except RpcError as error:
                if error.kind != "conflict" or attempt == 5:
                    raise
        # Wait for the desktop's projection, so its independent tab groups can
        # select the moved pane using the same stable pane and terminal IDs.
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            current = json.loads(subprocess.check_output(["herdr-app", "ls"], text=True, timeout=5))
            destination = next((s for s in current["spaces"] if s["id"] == target_address), {})
            if any(p.get("terminal") == terminal for t in destination.get("tabs", []) for p in t.get("terminals", [])):
                return {"space": target_address, "pane": args["pane"], "terminal": terminal}
            time.sleep(0.15)
        # The core write is durable even if the screen takes longer to refresh.
        return {"space": target_address, "pane": args["pane"], "terminal": terminal, "pending": True}
    finally:
        if label_before is not None and not committed:
            rpc("terminal.label", terminal=terminal, labels=label_before)


if __name__ == "__main__":
    try:
        print(json.dumps(move(json.loads(sys.argv[1])), ensure_ascii=False))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
