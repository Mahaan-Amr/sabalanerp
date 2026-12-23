import tempfile
import unittest
from pathlib import Path

from docker_engine_controller import Journal, Blocked, replace_engine


class EngineTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_interrupted_operation_cannot_be_replaced_or_replayed(self):
        with Journal(self.root, "operation-a") as journal:
            journal.record("FORWARD_INTENT")
        for operation in ("operation-a", "another"):
            with self.assertRaises(Blocked), Journal(self.root, operation):
                self.fail("unresolved intent was ignored")
        self.assertIn("FORWARD_INTENT", (self.root / "engine.active").read_text())

    def test_only_a_fully_verified_operation_can_archive_the_active_marker(self):
        with Journal(self.root, "op") as journal:
            self.assertEqual(replace_engine(journal, Site()), "UPGRADED")
        self.assertFalse((self.root / "engine.active").exists())
        self.assertIn("UPGRADED", (self.root / "engine-op.jsonl").read_text())
        with self.assertRaises(Blocked), Journal(self.root, "op"):
            self.fail("completed operation reused")


    def test_failed_release_gate_restores_the_original_once_under_the_fence(self):
        class FailedTarget(Site):
            def unchanged_release(self, version):
                return version == "29.2.1" and self.engine == version

        site = FailedTarget()
        with Journal(self.root, "op") as journal:
            self.assertEqual(replace_engine(journal, site), "ROLLED_BACK")
        self.assertEqual(site.engine, "29.2.1")
        self.assertEqual((self.root / "engine-op.jsonl").read_text().count("REVERSE_INTENT"), 1)


    def test_reopen_requires_same_live_owner_at_atomic_transfer(self):
        class Lost(Site):
            def reopen(self, **contract):
                self.owner = ("host-lock", "replacement", "lease")
                return super().reopen(**contract)

        site = Lost()
        with self.assertRaises(Blocked), Journal(self.root, "op") as journal:
            replace_engine(journal, site)
        self.assertIsNotNone(site.fence)
        self.assertIn("CONTROLLED_RECOVERY", (self.root / "engine.active").read_text())

    def test_session_loss_during_install_leaves_target_fenced(self):
        class Lost(Site):
            def install(self, version):
                super().install(version)
                self.owner = ("host-lock", "replacement", "lease")

        site = Lost()
        with self.assertRaises(Blocked), Journal(self.root, "op") as journal:
            replace_engine(journal, site)
        self.assertEqual(site.engine, "29.10.2")
        self.assertIsNotNone(site.fence)
        self.assertIn("CONTROLLED_RECOVERY", (self.root / "engine.active").read_text())

    def test_no_replay_after_failure_of_reverse_gates(self):
        site = Site()
        site.health = False
        with self.assertRaises(Blocked), Journal(self.root, "op") as journal:
            replace_engine(journal, site)
        self.assertIsNotNone(site.fence)
        self.assertEqual((self.root / "engine.active").read_text().count("REVERSE_INTENT"), 1)

    def test_owner_rejects_a_reconnected_database_even_with_same_advisory_key(self):
        from docker_engine_controller import DatabaseOwner

        class Connection:
            autocommit = True
            pid = 123

            def execute(self, query, params=()):
                return self

            def fetchone(self):
                return (self.pid, "startup", "database", "cluster", True)

        db = Connection()
        owner = DatabaseOwner(db, "database", "cluster")
        db.pid = 124
        with self.assertRaises(Blocked):
            owner.check()

    def test_generic_503_is_insufficient_without_operation_bound_edge_identity(self):
        from docker_engine_controller import EdgeFence

        def probe(host):
            return 503, "op" if host == "first.example" else None

        with self.assertRaises(Blocked):
            EdgeFence(("first.example", "second.example"), "op", probe).check()


    def test_a_transient_lease_failure_is_latched_even_after_recovery(self):
        from docker_engine_controller import Supervisor

        site = Site()
        with self.assertRaises(Blocked), Supervisor(site.ownership) as supervisor:
            original = site.owner
            site.owner = ("host-lock", "pg-session", None)
            with self.assertRaises(Blocked):
                supervisor.check()
            site.owner = original
            with self.assertRaises(Blocked):
                supervisor.check()


class Site:
    def __init__(self):
        self.engine = "29.2.1"
        self.owner = ("host-lock", "pg-session", "lease")
        self.fence = None
        self.health = True

    def ownership(self):
        return self.owner

    def evidence(self, operation, gate):
        if gate == "independent-fence":
            self.fence = ("a", "b")
        assert gate != "reopen"
        return "a" * 64

    def reopen(self, *, operation, outcome, version, owner, fence, deadline, transfer):
        def commit():
            assert operation == "op" and self.engine == version
            assert outcome == ("UPGRADED" if version == "29.10.2" else "ROLLED_BACK")
            assert self.owner == owner and self.fence == fence
            assert (deadline is None) == (outcome == "ROLLED_BACK")
            self.fence = self.owner = None
            return "b" * 64
        transfer(commit)

    def verify_fence(self):
        return self.fence

    def install(self, version):
        self.engine = version

    def unchanged_release(self, version):
        return self.health and self.engine == version
