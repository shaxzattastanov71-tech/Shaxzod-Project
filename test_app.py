import gc
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

import app as app_module


class AppTestCase(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        app_module.DATABASE = Path(self.temp_dir.name) / "test.db"
        app_module.app.config.update(TESTING=True, SECRET_KEY="test-secret")
        app_module.init_db()
        self.client = app_module.app.test_client()

    def tearDown(self):
        app_module.DATABASE = Path(app_module.BASE_DIR) / "tickets.db"
        gc.collect()
        try:
            self.temp_dir.cleanup()
        except PermissionError:
            pass

    def register(self, student_id="TEST-001", email="test@example.com", password="123456"):
        return self.client.post("/api/register", json={
            "fullName": "Test User",
            "studentId": student_id,
            "email": email,
            "password": password,
        })

    def test_health_and_events(self):
        health = self.client.get("/api/health")
        events = self.client.get("/api/events")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(events.status_code, 200)
        self.assertIsInstance(events.json, list)
        self.assertGreaterEqual(len(events.json or []), 6)

    def test_register_login_and_change_password(self):
        registered = self.register()
        self.assertEqual(registered.status_code, 201)

        changed = self.client.put("/api/password", json={
            "currentPassword": "123456",
            "newPassword": "654321",
        })
        self.assertEqual(changed.status_code, 200)

        self.client.post("/api/logout")
        login = self.client.post("/api/login", json={
            "identifier": "TEST-001",
            "password": "654321",
        })
        self.assertEqual(login.status_code, 200)

    def test_create_ticket_participants_and_export(self):
        self.register()
        ticket = self.client.post("/api/tickets", json={"eventId": "ev-startup"})
        self.assertEqual(ticket.status_code, 201)

        os.environ["ORGANIZER_STUDENT_ID"] = "TEST-001"
        participants = self.client.get("/api/participants?eventId=ev-startup")
        self.assertEqual(participants.status_code, 200)
        self.assertIsInstance(participants.json, list)
        self.assertEqual(len(participants.json or []), 1)

        exported = self.client.get("/api/participants/export?eventId=ev-startup")
        self.assertEqual(exported.status_code, 200)
        self.assertEqual(exported.mimetype, "text/csv")
        os.environ.pop("ORGANIZER_STUDENT_ID", None)

    def test_organizer_can_delete_received_application(self):
        self.register(student_id="APPLICANT-001", email="applicant@example.com")
        ticket = self.client.post("/api/tickets", json={"eventId": "ev-startup"})
        self.assertEqual(ticket.status_code, 201)
        ticket_code = ticket.json["code"]

        os.environ["ORGANIZER_STUDENT_ID"] = "ORGANIZER-001"
        denied = self.client.delete(f"/api/participants/{ticket_code}")
        self.assertEqual(denied.status_code, 403)

        self.register(student_id="ORGANIZER-001", email="organizer@example.com")
        deleted = self.client.delete(f"/api/participants/{ticket_code}")
        self.assertEqual(deleted.status_code, 200)
        self.assertTrue(deleted.json["ok"])

        participants = self.client.get("/api/participants?eventId=ev-startup")
        self.assertEqual(participants.status_code, 200)
        self.assertEqual(participants.json, [])
        self.assertEqual(self.client.delete(f"/api/participants/{ticket_code}").status_code, 404)
        os.environ.pop("ORGANIZER_STUDENT_ID", None)

    def test_duplicate_email_and_ticket(self):
        first = self.register()
        self.assertEqual(first.status_code, 201)

        duplicate = self.register(student_id="TEST-002", email="test@example.com")
        self.assertEqual(duplicate.status_code, 409)

        ticket = self.client.post("/api/tickets", json={"eventId": "ev-startup"})
        self.assertEqual(ticket.status_code, 201)
        duplicate_ticket = self.client.post("/api/tickets", json={"eventId": "ev-startup"})
        self.assertEqual(duplicate_ticket.status_code, 409)

    def test_update_and_delete_event(self):
        self.register(student_id="ADMIN-001", email="admin@example.com")
        os.environ["ORGANIZER_STUDENT_ID"] = "ADMIN-001"
        updated = self.client.put("/api/events/ev-startup", json={
            "title": "Updated Startup",
            "date": "15-dekabr, 18:00",
            "location": "New Hall",
            "category": "Texnologiya",
            "capacity": 150,
        })
        self.assertEqual(updated.status_code, 200)

        deleted = self.client.delete("/api/events/ev-startup")
        self.assertEqual(deleted.status_code, 200)
        os.environ.pop("ORGANIZER_STUDENT_ID", None)


if __name__ == "__main__":
    unittest.main()
