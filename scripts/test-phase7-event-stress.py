"""Fixed-seed bounded event pressure over the production file journal.

This is an isolated generated-file/SQLite stress driver.  It uses the real
fusion_local_files enqueue/perform/recover path, not a copied state machine.
It deliberately records a deterministic event stream, a library-scope
rejection, duplicate delivery, a child-process exit and cancellation.  It is
not a GUI, phone, SMB or cross-volume test.
"""
from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / "work" / "phase7" / "event-stress"
WORK.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(ROOT / "deployment" / "librephotos"))
from fusion_catalog import Catalog  # noqa: E402
from fusion_copy_files import enqueue  # noqa: E402
from fusion_file_plan import FileOperationError  # noqa: E402
from fusion_local_files import perform, recover  # noqa: E402

fixture_spec = importlib.util.spec_from_file_location("phase7_fixture", ROOT / "scripts" / "test-desktop-host.py")
fixture = importlib.util.module_from_spec(fixture_spec)
assert fixture_spec.loader is not None
fixture_spec.loader.exec_module(fixture)

SEED = 7042026
CHILD_EXIT = 77


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def child_main() -> int:
    if len(sys.argv) != 4 or sys.argv[1] != "--child":
        return -1
    request = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
    config = request["config"]
    spec = request["spec"]
    checkpoint = sys.argv[3]
    def stop(point: str) -> None:
        if point == checkpoint:
            os._exit(CHILD_EXIT)
    perform(Catalog(config), spec, stop)
    return 0


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == "--child":
        code = child_main()
        if code >= 0:
            raise SystemExit(code)

    run = WORK / f"run-{uuid.uuid4().hex[:8]}"
    run.mkdir()
    libraries = []
    configs = {}
    source_hashes: dict[str, str] = {}
    specs: list[dict] = []
    for library in ("one", "two"):
        root = run / library
        source = root / "originals"
        upload = root / "upload"
        source.mkdir(parents=True)
        upload.mkdir()
        database = run / f"{library}.db"
        fixture.database(database, source, upload)
        target = root / "Target"
        target.mkdir()
        # The generated fixture has folder 1; folder 3 is our managed target.
        import sqlite3
        with sqlite3.connect(database) as connection:
            connection.execute(
                "INSERT INTO albums(id,name,path,file_types,excluded_folders) VALUES(3,?,?,7,'[]')",
                (target.name, str(root)),
            )
            connection.execute(
                "INSERT INTO afolders(id,album_id,name,path) VALUES(3,3,?,?)",
                (target.name, str(target)),
            )
        libraries.append(dict(id=library, database=str(database), uploadPath=str(upload)))
        configs[library] = dict(
            enabled=False,
            statePath=str(run / "host.db"),
            cachePath=str(run / "cache"),
            currentLibrary=library,
            libraries=libraries,
        )
        for index in range(6):
            operation = str(uuid.uuid5(uuid.NAMESPACE_URL, f"photo-fusion-phase7-{SEED}-{library}-{index}"))
            path = source / f"stress-{library}-{index:02d}.jpg"
            path.write_bytes(f"phase7 fixed seed {SEED} {library} {index}\n".encode("ascii"))
            expected = dict(size=path.stat().st_size, mtime_ns=path.stat().st_mtime_ns, sha256=digest(path))
            source_hashes[str(path)] = expected["sha256"]
            specs.append(
                dict(
                    origin="photo-fusion-desktop-file-v1",
                    scope="copy",
                    library=library,
                    action="copy",
                    file_path=str(path),
                    target_path=str(target),
                    target_folder_id=3,
                    policy="keep_both",
                    operation_id=operation,
                    resources=[
                        dict(
                            source=str(path),
                            suffix=".jpg",
                            metadata=dict(
                                size=expected["size"],
                                file_type=1,
                                width=64,
                                height=48,
                                format_label="JPG",
                                created_at=1,
                                modified_at=int(path.stat().st_mtime),
                                taken_date=0,
                            ),
                            expected=expected,
                            pair=None,
                        )
                    ],
                )
            )

    events: list[dict] = []
    def event(kind: str, **extra: object) -> None:
        events.append(dict(index=len(events), kind=kind, **extra))

    # Queue every operation while switching away from its pinned library first.
    # This proves the public enqueue guard instead of silently changing scope.
    for spec in specs:
        wrong = "two" if spec["library"] == "one" else "one"
        configs[spec["library"]]["currentLibrary"] = wrong
        try:
            enqueue(Catalog(configs[spec["library"]]), spec)
        except FileOperationError as error:
            assert error.code == "library_changed"
            event("scope-switch-rejected", library=spec["library"])
        else:
            raise AssertionError("a switched library must reject the queued operation")
        configs[spec["library"]]["currentLibrary"] = spec["library"]
        cat = Catalog(configs[spec["library"]])
        enqueue(cat, spec)
        event("enqueue", operation=spec["operation_id"], library=spec["library"])
        enqueue(cat, spec)
        event("duplicate-enqueue", operation=spec["operation_id"])

    def extra_spec(library: str, label: str, ordinal: int) -> dict:
        base = next(item for item in specs if item["library"] == library)
        value = copy.deepcopy(base)
        operation = str(uuid.uuid5(uuid.NAMESPACE_URL, f"photo-fusion-phase7-{SEED}-{label}-{ordinal}"))
        path = run / library / "originals" / f"stress-{label}-{ordinal:02d}.jpg"
        path.write_bytes(f"phase7 fixed seed {SEED} {label} {ordinal}\n".encode("ascii"))
        expected = dict(size=path.stat().st_size, mtime_ns=path.stat().st_mtime_ns, sha256=digest(path))
        source_hashes[str(path)] = expected["sha256"]
        value["operation_id"] = operation
        value["file_path"] = str(path)
        value["resources"][0]["source"] = str(path)
        value["resources"][0]["expected"] = expected
        value["resources"][0]["metadata"].update(size=expected["size"], modified_at=int(path.stat().st_mtime))
        return value

    # A fresh Catalog instance resumes the queued work.  The child exit is a
    # real process exit at the commit boundary; recovery then owns the retry.
    child_spec = next(item for item in specs if item["library"] == "one")
    child_request = run / "child-request.json"
    child_request.write_text(json.dumps(dict(config=configs["one"], spec=child_spec)), encoding="utf-8")
    child = subprocess.run(
        [sys.executable, str(Path(__file__)), "--child", str(child_request), "committed"],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    assert child.returncode == CHILD_EXIT, (child.returncode, child.stdout, child.stderr)
    resumed = Catalog(configs["one"])
    with resumed.db("one") as connection:
        before = connection.execute(
            "SELECT phase FROM fusion_file_operations WHERE operation_id=?",
            ("desktop-file-" + child_spec["operation_id"],),
        ).fetchone()
    assert before and before["phase"] == "committed", before
    event("child-exit", operation=child_spec["operation_id"], exit_code=child.returncode)
    recover(resumed)
    with resumed.db("one") as connection:
        after = connection.execute(
            "SELECT phase FROM fusion_file_operations WHERE operation_id=?",
            ("desktop-file-" + child_spec["operation_id"],),
        ).fetchone()
    assert after and after["phase"] == "done", after
    event("restart-recover", operation=child_spec["operation_id"], phase=after["phase"], library="one")

    # Simulate a disconnected/offline interval with fresh operations: queue
    # them, do not execute them, then reopen the catalog and recover later.
    deferred = [extra_spec("two", "offline", i) for i in range(2)]
    for spec in deferred:
        cat = Catalog(configs[spec["library"]])
        enqueue(cat, spec)
        event("offline-queue", operation=spec["operation_id"])
    reopened = Catalog(configs["two"])
    recover(reopened)
    for spec in deferred:
        with reopened.db("two") as connection:
            row = connection.execute(
                "SELECT phase FROM fusion_file_operations WHERE operation_id=?",
                ("desktop-file-" + spec["operation_id"],),
            ).fetchone()
        assert row and row["phase"] == "done", row
    event("reconnect-recover", recovered=len(deferred), library="two")

    # Cancel one fresh queued operation before execution.  Its source must
    # remain and no destination row/file may be published.
    cancel_spec = extra_spec("two", "cancel", 0)
    cancel_cat = Catalog(configs["two"])
    enqueue(cancel_cat, cancel_spec)
    with cancel_cat.db("two", True) as connection:
        connection.execute(
            "UPDATE fusion_file_operations SET cancel_requested=1 WHERE operation_id=?",
            ("desktop-file-" + cancel_spec["operation_id"],),
        )
    cancel_result = recover(cancel_cat)
    assert cancel_result
    with cancel_cat.db("two") as connection:
        row = connection.execute(
            "SELECT phase FROM fusion_file_operations WHERE operation_id=?",
            ("desktop-file-" + cancel_spec["operation_id"],),
        ).fetchone()
    assert row and row["phase"] == "cancelled", row
    assert Path(cancel_spec["resources"][0]["source"]).exists()
    event("cancel-before-publish", operation=cancel_spec["operation_id"])

    # Process the remaining operations one by one, including duplicate delivery
    # after completion.  All results are from the actual journal executor.
    processed = {cancel_spec["operation_id"]}
    for spec in specs:
        if spec["operation_id"] in processed:
            continue
        configs[spec["library"]]["currentLibrary"] = spec["library"]
        cat = Catalog(configs[spec["library"]])
        result = perform(cat, spec)
        assert result["file_id"] is not None
        event("perform", operation=spec["operation_id"], library=spec["library"])
        replay = perform(Catalog(configs[spec["library"]]), spec)
        assert replay["file_id"] == result["file_id"]
        event("duplicate-perform", operation=spec["operation_id"])
        processed.add(spec["operation_id"])

    # The child operation may already have been committed by recovery; every
    # non-cancelled family has exactly one destination and one journal receipt.
    all_specs = specs + deferred + [cancel_spec]
    for spec in all_specs:
        path = Path(spec["resources"][0]["source"])
        assert digest(path) == source_hashes[str(path)]
        destination = Path(spec["target_path"]) / path.name
        if spec["operation_id"] == cancel_spec["operation_id"]:
            assert not destination.exists(), "Cancelled task published a destination"
            with Catalog(configs[spec["library"]]).db(spec["library"]) as connection:
                assert connection.execute("SELECT COUNT(*) FROM afiles WHERE name=?", (path.name,)).fetchone()[0] == 0
            continue
        assert destination.exists() and digest(destination) == source_hashes[str(path)]
        with Catalog(configs[spec["library"]]).db(spec["library"]) as connection:
            rows = connection.execute(
                "SELECT phase FROM fusion_file_operations WHERE operation_id=?",
                ("desktop-file-" + spec["operation_id"],),
            ).fetchall()
        assert len(rows) == 1 and rows[0]["phase"] == "done", rows

    # Exactly 12 operations x (scope rejection + enqueue + duplicate enqueue),
    # plus restart/child/offline/reconnect/cancel and two events per processed
    # operation.  Keep the count as a machine-checkable bounded pressure claim.
    assert 30 <= len(events) <= 100, len(events)
    report = dict(
        passed=True,
        seed=SEED,
        eventCount=len(events),
        events=events,
        baseOperations=len(specs),
        operations=len(all_specs),
        schedule="Fixed deterministic sequence; seed labels fixture identities, not a random scheduler",
        cancelledOperation=cancel_spec["operation_id"],
        childExitCode=CHILD_EXIT,
        sourceHashesPreserved=True,
        actualProductionModules=["fusion_copy_files.enqueue", "fusion_local_files.perform", "fusion_local_files.recover"],
        generatedOnly=True,
        nativeGuiE2E=False,
        physicalPhone=False,
        crossVolume=False,
        scope="Actual production journal executor with generated files and isolated SQLite; fixed-seed bounded pressure only.",
    )
    (WORK / "stress-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    (WORK / "stress-events.jsonl").write_text("\n".join(json.dumps(item, ensure_ascii=False) for item in events) + "\n", encoding="utf-8")
    print(f"PASS fixed-seed event pressure: {len(events)} events, {len(specs)} operations, child exit {CHILD_EXIT}", flush=True)


if __name__ == "__main__":
    main()
