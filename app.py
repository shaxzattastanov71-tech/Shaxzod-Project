import secrets
import sqlite3
import os
from functools import wraps
from pathlib import Path
import re
import csv
from io import BytesIO, StringIO
import time
from urllib.parse import urlsplit

from flask import Flask, abort, jsonify, request, send_from_directory, Response, session, g, has_app_context
from werkzeug.security import generate_password_hash, check_password_hash
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas


BASE_DIR = Path(__file__).resolve().parent
DATABASE = Path(os.environ.get("DATABASE_PATH", BASE_DIR / "tickets.db")).expanduser()
DATABASE.parent.mkdir(parents=True, exist_ok=True)
app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY") or secrets.token_hex(32)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("SESSION_COOKIE_SECURE", "false").lower() == "true",
    MAX_CONTENT_LENGTH=1024 * 1024,
)


EMAIL_PATTERN = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")

LOGIN_ATTEMPTS = {}
LOGIN_LIMIT = 5
LOGIN_WINDOW_SECONDS = 300


def validate_account_text(value, field_name, max_length):
    text = str(value or "").strip()
    if not text:
        return None, f"{field_name}ni kiriting"
    if len(text) > max_length:
        return None, f"{field_name} juda uzun"
    return text, None


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not session.get("user_id"):
            return jsonify({"error": "Avval tizimga kiring"}), 401
        return view(*args, **kwargs)

    return wrapped


def organizer_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        user_id = session.get("user_id")
        if not user_id:
            return jsonify({"error": "Tashkilotchi akkauntiga kiring"}), 401
        organizer_id = os.environ.get("ORGANIZER_STUDENT_ID", "").strip()
        if organizer_id:
            with get_db() as connection:
                user = connection.execute(
                    "SELECT student_id FROM users WHERE id = ?",
                    (user_id,),
                ).fetchone()
            if not user or user["student_id"] != organizer_id:
                return jsonify({"error": "Bu amal faqat tashkilotchi uchun"}), 403
        return view(*args, **kwargs)

    return wrapped


def get_db():
    if has_app_context():
        if "database" not in g:
            g.database = sqlite3.connect(DATABASE)
            g.database.row_factory = sqlite3.Row
        return g.database
    connection = sqlite3.connect(DATABASE)
    connection.row_factory = sqlite3.Row
    return connection


@app.teardown_appcontext
def close_db(exception=None):
    connection = g.pop("database", None)
    if connection is not None:
        connection.close()


def init_db():
    with get_db() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                full_name TEXT NOT NULL,
                student_id TEXT UNIQUE NOT NULL,
                email TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL DEFAULT ''
            )
            """
        )
        user_columns = {row["name"] for row in connection.execute("PRAGMA table_info(users)").fetchall()}
        if "password_hash" not in user_columns:
            connection.execute("ALTER TABLE users ADD COLUMN password_hash TEXT NOT NULL DEFAULT ''")
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS events (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                date TEXT NOT NULL,
                location TEXT NOT NULL,
                category TEXT NOT NULL,
                capacity INTEGER NOT NULL DEFAULT 100
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS registration (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id TEXT NOT NULL,
                user_id INTEGER NOT NULL,
                cancelled INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(event_id, user_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS waiting_list (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id TEXT NOT NULL,
                user_id INTEGER NOT NULL,
                position INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(event_id, user_id)
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS tickets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT UNIQUE NOT NULL,
                event_id TEXT NOT NULL,
                full_name TEXT NOT NULL,
                student_id TEXT NOT NULL,
                email TEXT NOT NULL,
                checked_in INTEGER NOT NULL DEFAULT 0,
                waitlisted INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS access_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ticket_code TEXT NOT NULL,
                event_id TEXT,
                result TEXT NOT NULL,
                checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        columns = {row["name"] for row in connection.execute("PRAGMA table_info(tickets)").fetchall()}
        if "waitlisted" not in columns:
            connection.execute("ALTER TABLE tickets ADD COLUMN waitlisted INTEGER NOT NULL DEFAULT 0")
        default_events = (
            ("ev-startup", "Startup Weekend", "11-dekabr, 18:00", "Innovatsiya markazi", "Texnologiya", 100),
            ("ev-robot", "Robototexnika master-klass", "14-dekabr, 15:30", "4-bino, A-205", "Texnologiya", 100),
            ("ev-football", "Talabalar kubogi — Final", "16-dekabr, 16:00", "Universitet stadioni", "Sport", 100),
            ("ev-theatre", "“Tinchlik” drama kechasi", "18-dekabr, 19:00", "Madaniyat saroyi", "Madaniyat", 100),
            ("ev-picnic", "Kuzgi talabalar pikniki", "20-dekabr, 12:00", "Bog‘ hududi", "Madaniyat", 100),
            ("ev-volleyball", "Sohil voleyboli turniri", "22-dekabr, 14:00", "Sport maydonchasi", "Sport", 100),
        )
        connection.executemany(
            "INSERT OR IGNORE INTO events (id, title, date, location, category, capacity) VALUES (?, ?, ?, ?, ?, ?)",
            default_events,
        )


@app.route("/")
def index():
    return send_from_directory(BASE_DIR, "index.html")


@app.route("/download/tadbirga-kirish.zip")
def download_project():
    return send_from_directory(
        BASE_DIR,
        "tadbirga-kirish.zip",
        as_attachment=True,
        download_name="tadbirga-kirish.zip",
    )


@app.route("/<path:filename>")
def static_files(filename):
    if filename not in {"styles.css", "app.js", "favicon.svg"}:
        abort(404)
    return send_from_directory(BASE_DIR, filename)


@app.route("/api/register", methods=["POST"])
def register_account():
    data = request.get_json(silent=True) or {}
    required = ("fullName", "studentId", "email", "password")
    if any(not str(data.get(field, "")).strip() for field in required):
        return jsonify({"error": "Barcha maydonlarni to'ldiring"}), 400
    password = str(data["password"])
    if len(password) < 6:
        return jsonify({"error": "Parol kamida 6 belgidan iborat bo'lishi kerak"}), 400

    student_id, error = validate_account_text(data.get("studentId"), "Talaba ID", 20)
    if error:
        return jsonify({"error": error}), 400
    email, error = validate_account_text(data.get("email"), "Email", 100)
    if error:
        return jsonify({"error": error}), 400
    full_name, error = validate_account_text(data.get("fullName"), "Ism va familiya", 100)
    if error:
        return jsonify({"error": error}), 400
    assert student_id is not None
    assert email is not None
    assert full_name is not None
    if not EMAIL_PATTERN.match(email):
        return jsonify({"error": "Noto'g'ri email formati"}), 400

    with get_db() as connection:
        existing = connection.execute(
            "SELECT id FROM users WHERE student_id = ? OR email = ?",
            (student_id.strip(), email.strip().lower()),
        ).fetchone()
        if existing:
            return jsonify({"error": "Bu talaba ID yoki email allaqon ro'yxatdan o'tgan"}), 409
        cursor = connection.execute(
            """
            INSERT INTO users (full_name, student_id, email, password_hash)
            VALUES (?, ?, ?, ?)
            """,
            (
                full_name,
                student_id.strip(),
                email.strip().lower(),
                generate_password_hash(password),
            ),
        )
        user_id = cursor.lastrowid

    session["user_id"] = user_id
    return jsonify({
        "ok": True,
        "fullName": full_name,
        "studentId": student_id,
    }), 201


@app.route("/api/login", methods=["POST"])
def login_account():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier", "")).strip()
    password = str(data.get("password", ""))
    if not identifier or not password:
        return jsonify({"error": "Login va parolni kiriting"}), 400

    with get_db() as connection:
        user = connection.execute(
            "SELECT id, full_name, student_id, email, password_hash FROM users "
            "WHERE student_id = ? OR email = ?",
            (identifier, identifier.lower()),
        ).fetchone()
    if not user or not check_password_hash(user["password_hash"], password):
        ip_address = request.remote_addr
        current_time = time.time()
        window_start = current_time - LOGIN_WINDOW_SECONDS

        # Remove old attempts
        LOGIN_ATTEMPTS[ip_address] = [
            attempt for attempt in LOGIN_ATTEMPTS.get(ip_address, [])
            if attempt > window_start
        ]

        # Check if the user has exceeded the login limit
        if len(LOGIN_ATTEMPTS.get(ip_address, [])) >= LOGIN_LIMIT:
            return jsonify({"error": "Ko'p marta urinish. Iltimos, bir necha daqiqa kuting."}), 429

        # Log the failed attempt
        LOGIN_ATTEMPTS.setdefault(ip_address, []).append(current_time)

        return jsonify({"error": "Login yoki parol noto'g'ri"}), 401

    session["user_id"] = user["id"]
    return jsonify({
        "ok": True,
        "fullName": user["full_name"],
        "studentId": user["student_id"],
    })


@app.route("/api/logout", methods=["POST"])
def logout_account():
    session.pop("user_id", None)
    return jsonify({"ok": True})


@app.route("/api/me")
def current_account():
    user_id = session.get("user_id")
    if not user_id:
        return jsonify({"authenticated": False})
    with get_db() as connection:
        user = connection.execute(
            "SELECT full_name, student_id, email FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
    if not user:
        return jsonify({"authenticated": False})
    return jsonify({
        "authenticated": True,
        "fullName": user["full_name"],
        "studentId": user["student_id"],
        "email": user["email"],
    })


@app.route("/api/tickets", methods=["GET"])
@login_required
def tickets():
    with get_db() as connection:
        rows = connection.execute(
            """
            SELECT code, event_id, full_name, student_id, email, checked_in, waitlisted
            FROM tickets WHERE student_id = (
                SELECT student_id FROM users WHERE id = ?
            ) ORDER BY id DESC
            """,
            (session["user_id"],),
        ).fetchall()
    return jsonify(
        [
            {
                "code": row["code"],
                "eventId": row["event_id"],
                "fullName": row["full_name"],
                "studentId": row["student_id"],
                "email": row["email"],
                "checkedIn": bool(row["checked_in"]),
                "waitlisted": bool(row["waitlisted"]),
            }
            for row in rows
        ]
    )


@app.route("/api/tickets", methods=["POST"])
@login_required
def create_ticket():
    data = request.get_json(silent=True) or {}
    event_id = str(data.get("eventId", "")).strip()
    if not event_id:
        return jsonify({"error": "Tadbirni tanlang"}), 400

    code = secrets.token_urlsafe(18)
    with get_db() as connection:
        user = connection.execute(
            "SELECT full_name, student_id, email FROM users WHERE id = ?",
            (session["user_id"],),
        ).fetchone()
        if not user:
            session.clear()
            return jsonify({"error": "Hisob topilmadi. Qayta kiring"}), 401
        existing = connection.execute(
            "SELECT id FROM tickets WHERE event_id = ? AND student_id = ?",
            (event_id, user["student_id"]),
        ).fetchone()
        if existing:
            return jsonify({"error": "Siz bu tadbirga allaqachon ro'yxatdan o'tgansiz"}), 409
        event = connection.execute(
            "SELECT capacity FROM events WHERE id = ?",
            (event_id,),
        ).fetchone()
        if not event:
            return jsonify({"error": "Tadbir topilmadi"}), 404
        registered = connection.execute(
            "SELECT count(*) FROM tickets WHERE event_id = ? AND waitlisted = 0",
            (event_id,),
        ).fetchone()[0]
        waitlisted = registered >= event["capacity"]
        connection.execute(
            """
            INSERT INTO tickets (code, event_id, full_name, student_id, email, waitlisted)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                code,
                event_id,
                user["full_name"],
                user["student_id"],
                user["email"],
                int(waitlisted),
            ),
        )

    return jsonify(
        {
            "code": code,
            "eventId": event_id,
            "fullName": user["full_name"],
            "studentId": user["student_id"],
            "email": user["email"],
            "checkedIn": False,
            "waitlisted": waitlisted,
        }
    ), 201


@app.route("/api/checkin", methods=["POST"])
@organizer_required
def checkin():
    data = request.get_json(silent=True) or {}
    code = str(data.get("code", "")).strip().upper()
    if not code:
        return jsonify({"error": "Chipta kodi kiritilmadi"}), 400

    with get_db() as connection:
        ticket = connection.execute(
            "SELECT code, event_id, full_name, checked_in FROM tickets WHERE upper(code) = ?",
            (code,),
        ).fetchone()
        if not ticket:
            connection.execute(
                "INSERT INTO access_log (ticket_code, result) VALUES (?, ?)",
                (code, "Yaroqsiz"),
            )
            return jsonify({"error": "Chipta topilmadi"}), 404
        if ticket["checked_in"]:
            connection.execute(
                "INSERT INTO access_log (ticket_code, event_id, result) VALUES (?, ?, ?)",
                (ticket["code"], ticket["event_id"], "Avval ishlatilgan"),
            )
            return jsonify({"error": "Bu chipta oldin ishlatilgan", "fullName": ticket["full_name"]}), 409
        connection.execute(
            "UPDATE tickets SET checked_in = 1 WHERE code = ?",
            (ticket["code"],),
        )
        connection.execute(
            "INSERT INTO access_log (ticket_code, event_id, result) VALUES (?, ?, ?)",
            (ticket["code"], ticket["event_id"], "Ruxsat"),
        )

    return jsonify({"ok": True, "fullName": ticket["full_name"]})


@app.route("/api/stats")
@organizer_required
def stats():
    with get_db() as connection:
        event_count = connection.execute("SELECT count(*) FROM events").fetchone()[0]
        ticket_count = connection.execute("SELECT count(*) FROM tickets").fetchone()[0]
        checked_in_count = connection.execute(
            "SELECT count(*) FROM tickets WHERE checked_in = 1"
        ).fetchone()[0]
    return jsonify(
        {
            "eventCount": event_count,
            "ticketCount": ticket_count,
            "checkedInCount": checked_in_count,
        }
    )


EVENT_NAMES = {
    "ev-startup": "Startup Weekend",
    "ev-robot": "Robototexnika master-klass",
    "ev-football": "Talabalar kubogi — Final",
    "ev-theatre": "“Tinchlik” drama kechasi",
    "ev-picnic": "Kuzgi talabalar pikniki",
    "ev-volleyball": "Sohil voleyboli turniri",
}


@app.route("/api/attendance")
@organizer_required
def attendance():
    with get_db() as connection:
        rows = connection.execute(
            "SELECT event_id, full_name, checked_in FROM tickets ORDER BY id DESC"
        ).fetchall()
    return jsonify(
        [
            {
                "eventTitle": EVENT_NAMES.get(row["event_id"], "Tadbir"),
                "fullName": row["full_name"],
                "checkedIn": bool(row["checked_in"]),
            }
            for row in rows
        ]
    )


@app.route("/api/events", methods=["GET"])
def list_events():
    with get_db() as connection:
        rows = connection.execute(
            "SELECT id, title, date, location, category, capacity FROM events ORDER BY rowid"
        ).fetchall()
    return jsonify([dict(row) for row in rows])


@app.route("/api/events", methods=["POST"])
@organizer_required
def create_event():
    data = request.get_json(silent=True) or {}
    required = ("title", "date", "location", "capacity")
    if any(not str(data.get(field, "")).strip() for field in required):
        return jsonify({"error": "Tadbir ma'lumotlarini to'liq kiriting"}), 400
    try:
        capacity = int(data["capacity"])
    except (TypeError, ValueError):
        return jsonify({"error": "Joylar soni noto'g'ri"}), 400
    if capacity < 1:
        return jsonify({"error": "Joylar soni kamida 1 bo'lishi kerak"}), 400

    event_id = f"ev-{secrets.token_hex(4)}"
    with get_db() as connection:
        connection.execute(
            "INSERT INTO events (id, title, date, location, category, capacity) VALUES (?, ?, ?, ?, ?, ?)",
            (
                event_id,
                data["title"].strip(),
                data["date"].strip(),
                data["location"].strip(),
                data.get("category", "Boshqa").strip() or "Boshqa",
                capacity,
            ),
        )
    return jsonify({"id": event_id, "title": data["title"].strip()}), 201


@app.route("/api/events/<event_id>", methods=["PUT"])
@organizer_required
def update_event(event_id):
    data = request.get_json(silent=True) or {}
    try:
        capacity = int(data["capacity"])
    except (KeyError, TypeError, ValueError):
        return jsonify({"error": "Joylar soni noto'g'ri"}), 400
    if capacity < 1:
        return jsonify({"error": "Joylar soni kamida 1 bo'lishi kerak"}), 400

    title = str(data.get("title", "")).strip()
    date = str(data.get("date", "")).strip()
    location = str(data.get("location", "")).strip()
    category = str(data.get("category", "Boshqa")).strip() or "Boshqa"
    if not title or not date or not location:
        return jsonify({"error": "Tadbir ma'lumotlarini to'liq kiriting"}), 400

    with get_db() as connection:
        event = connection.execute("SELECT id FROM events WHERE id = ?", (event_id,)).fetchone()
        if not event:
            return jsonify({"error": "Tadbir topilmadi"}), 404
        connection.execute(
            "UPDATE events SET title=?, date=?, location=?, category=?, capacity=? WHERE id=?",
            (title, date, location, category, capacity, event_id),
        )
    return jsonify({"ok": True, "id": event_id})


@app.route("/api/events/<event_id>", methods=["DELETE"])
@organizer_required
def delete_event(event_id):
    with get_db() as connection:
        event = connection.execute("SELECT id FROM events WHERE id = ?", (event_id,)).fetchone()
        if not event:
            return jsonify({"error": "Tadbir topilmadi"}), 404
        connection.execute("DELETE FROM tickets WHERE event_id = ?", (event_id,))
        connection.execute("DELETE FROM waiting_list WHERE event_id = ?", (event_id,))
        connection.execute("DELETE FROM registration WHERE event_id = ?", (event_id,))
        connection.execute("DELETE FROM events WHERE id = ?", (event_id,))
    return jsonify({"ok": True})


@app.route("/api/event-report/<event_id>")
@organizer_required
def event_report(event_id):
    with get_db() as connection:
        event = connection.execute(
            "SELECT id, title, capacity FROM events WHERE id = ?",
            (event_id,),
        ).fetchone()
        if not event:
            return jsonify({"error": "Tadbir topilmadi"}), 404
        registered = connection.execute(
            "SELECT count(*) FROM tickets WHERE event_id = ? AND waitlisted = 0",
            (event_id,),
        ).fetchone()[0]
        waitlisted = connection.execute(
            "SELECT count(*) FROM tickets WHERE event_id = ? AND waitlisted = 1",
            (event_id,),
        ).fetchone()[0]
        arrived = connection.execute(
            "SELECT count(*) FROM tickets WHERE event_id = ? AND checked_in = 1",
            (event_id,),
        ).fetchone()[0]
    return jsonify(
        {
            "title": event["title"],
            "capacity": event["capacity"],
            "registered": registered,
            "waitlisted": waitlisted,
            "arrived": arrived,
        }
    )


@app.route("/api/tickets/<code>/cancel", methods=["POST"])
@login_required
def cancel_ticket(code):
    with get_db() as connection:
        ticket = connection.execute(
            """
            SELECT t.id, t.event_id, t.waitlisted, t.checked_in
            FROM tickets t JOIN users u ON u.student_id = t.student_id
            WHERE t.code = ? AND u.id = ?
            """,
            (code, session["user_id"]),
        ).fetchone()
        if not ticket:
            return jsonify({"error": "Chipta topilmadi"}), 404
        if ticket["checked_in"]:
            return jsonify({"error": "Tadbirga kirgan chipta bekor qilinmaydi"}), 409

        connection.execute(
            "UPDATE tickets SET waitlisted = 2 WHERE id = ?",
            (ticket["id"],),
        )
        if not ticket["waitlisted"]:
            next_ticket = connection.execute(
                "SELECT id FROM tickets WHERE event_id = ? AND waitlisted = 1 "
                "ORDER BY id ASC LIMIT 1",
                (ticket["event_id"],),
            ).fetchone()
            if next_ticket:
                connection.execute(
                    "UPDATE tickets SET waitlisted = 0 WHERE id = ?",
                    (next_ticket["id"],),
                )
    return jsonify({"ok": True})


@app.route("/api/participants/<code>", methods=["DELETE"])
@organizer_required
def delete_participant(code):
    with get_db() as connection:
        ticket = connection.execute(
            "SELECT id, event_id, waitlisted, checked_in FROM tickets WHERE code = ?",
            (code,),
        ).fetchone()
        if not ticket:
            return jsonify({"error": "Ariza topilmadi"}), 404

        connection.execute("DELETE FROM tickets WHERE id = ?", (ticket["id"],))
        if not ticket["waitlisted"] and not ticket["checked_in"]:
            next_ticket = connection.execute(
                "SELECT id FROM tickets WHERE event_id = ? AND waitlisted = 1 "
                "ORDER BY id ASC LIMIT 1",
                (ticket["event_id"],),
            ).fetchone()
            if next_ticket:
                connection.execute(
                    "UPDATE tickets SET waitlisted = 0 WHERE id = ?",
                    (next_ticket["id"],),
                )

    return jsonify({"ok": True})


@app.route("/api/certificate/<code>")
def certificate(code):
    with get_db() as connection:
        ticket = connection.execute(
            """
            SELECT t.full_name, t.checked_in, e.title
            FROM tickets t
            LEFT JOIN events e ON e.id = t.event_id
            WHERE t.code = ?
            """,
            (code,),
        ).fetchone()
    if not ticket:
        return jsonify({"error": "Chipta topilmadi"}), 404
    if not ticket["checked_in"]:
        return jsonify({"error": "Sertifikat faqat tadbirda qatnashganlar uchun"}), 403

    from io import BytesIO
    buffer = BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=A4)
    width, height = A4
    pdf.setTitle("Ishtirok sertifikati")
    pdf.setFont("Helvetica-Bold", 24)
    pdf.drawCentredString(width / 2, height - 180, "ISHTIROK SERTIFIKATI")
    pdf.setFont("Helvetica", 13)
    pdf.drawCentredString(width / 2, height - 240, "Mazkur sertifikat")
    pdf.setFont("Helvetica-Bold", 20)
    pdf.drawCentredString(width / 2, height - 290, ticket["full_name"])
    pdf.setFont("Helvetica", 13)
    pdf.drawCentredString(width / 2, height - 330, f'"{ticket["title"]}" tadbirida ishtirok etganini tasdiqlaydi.')
    pdf.drawCentredString(width / 2, height - 400, "Tadbirga kirish tizimi")
    pdf.save()
    buffer.seek(0)
    return Response(
        buffer.getvalue(),
        mimetype="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{code}-sertifikat.pdf"'},
    )


@app.route("/api/participants")
@organizer_required
def participants():
    event_id = str(request.args.get("eventId", "")).strip()
    query = str(request.args.get("q", "")).strip().lower()
    status = str(request.args.get("status", "all")).strip().lower()

    clauses = []
    params = []
    if event_id:
        clauses.append("t.event_id = ?")
        params.append(event_id)
    if query:
        clauses.append("(lower(t.full_name) LIKE ? OR lower(t.student_id) LIKE ? OR lower(t.email) LIKE ? OR lower(t.code) LIKE ?)")
        search = f"%{query}%"
        params.extend([search, search, search, search])
    if status == "checked-in":
        clauses.append("t.checked_in = 1")
    elif status == "waiting":
        clauses.append("t.waitlisted = 1")
    elif status == "active":
        clauses.append("t.waitlisted = 0 AND t.checked_in = 0")

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db() as connection:
        rows = connection.execute(
            f"""
            SELECT t.code, t.event_id, t.full_name, t.student_id, t.email,
                   t.checked_in, t.waitlisted, t.created_at,
                   e.title AS event_title
            FROM tickets t
            LEFT JOIN events e ON e.id = t.event_id
            {where}
            ORDER BY t.id DESC
            """,
            params,
        ).fetchall()

    return jsonify([
        {
            "code": row["code"],
            "eventId": row["event_id"],
            "eventTitle": row["event_title"] or "Tadbir",
            "fullName": row["full_name"],
            "studentId": row["student_id"],
            "email": row["email"],
            "checkedIn": bool(row["checked_in"]),
            "waitlisted": bool(row["waitlisted"]),
            "createdAt": row["created_at"],
        }
        for row in rows
    ])


@app.route("/api/participants/export")
@organizer_required
def export_participants():
    event_id = str(request.args.get("eventId", "")).strip()
    query = str(request.args.get("q", "")).strip().lower()

    clauses = []
    params = []
    if event_id:
        clauses.append("t.event_id = ?")
        params.append(event_id)
    if query:
        clauses.append("(lower(t.full_name) LIKE ? OR lower(t.student_id) LIKE ? OR lower(t.email) LIKE ? OR lower(t.code) LIKE ?)")
        search = f"%{query}%"
        params.extend([search, search, search, search])
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    with get_db() as connection:
        rows = connection.execute(
            f"""
            SELECT t.code, t.full_name, t.student_id, t.email, t.checked_in,
                   t.waitlisted, t.created_at, e.title AS event_title
            FROM tickets t
            LEFT JOIN events e ON e.id = t.event_id
            {where}
            ORDER BY t.id DESC
            """,
            params,
        ).fetchall()

    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(["Chipta kodi", "F.I.O", "Talaba ID", "Email", "Tadbir", "Holat", "Ro'yxatdan o'tgan vaqti"])
    for row in rows:
        status = "Kutish ro'yxati" if row["waitlisted"] else ("Kirdi" if row["checked_in"] else "Faol")
        writer.writerow([row["code"], row["full_name"], row["student_id"], row["email"], row["event_title"] or "Tadbir", status, row["created_at"]])

    return Response(
        output.getvalue(),
        mimetype="text/csv",
        headers={"Content-Disposition": "attachment; filename=ishtirokchilar.csv"},
    )


@app.route("/api/health")
def health():
    return jsonify({"ok": True, "service": "Tadbirga kirish"})


@app.route("/favicon.ico")
def favicon():
    return "", 204


@app.route("/api/password", methods=["PUT"])
@login_required
def change_password():
    data = request.get_json(silent=True) or {}
    current_password = str(data.get("currentPassword", ""))
    new_password = str(data.get("newPassword", ""))
    if len(new_password) < 6:
        return jsonify({"error": "Yangi parol kamida 6 belgidan iborat bo'lishi kerak"}), 400

    with get_db() as connection:
        user = connection.execute(
            "SELECT password_hash FROM users WHERE id = ?",
            (session["user_id"],),
        ).fetchone()
        if not user or not check_password_hash(user["password_hash"], current_password):
            return jsonify({"error": "Joriy parol noto'g'ri"}), 401
        connection.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?",
            (generate_password_hash(new_password), session["user_id"]),
        )
    return jsonify({"ok": True})


@app.route("/api/account", methods=["DELETE"])
@login_required
def delete_account():
    user_id = session["user_id"]
    with get_db() as connection:
        user = connection.execute(
            "SELECT student_id FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        if not user:
            session.clear()
            return jsonify({"error": "Hisob topilmadi"}), 404
        connection.execute("DELETE FROM tickets WHERE student_id = ?", (user["student_id"],))
        connection.execute("DELETE FROM waiting_list WHERE user_id = ?", (user_id,))
        connection.execute("DELETE FROM registration WHERE user_id = ?", (user_id,))
        connection.execute("DELETE FROM users WHERE id = ?", (user_id,))
    session.clear()
    return jsonify({"ok": True})


@app.before_request
def protect_cross_origin_requests():
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin = request.headers.get("Origin")
        if origin:
            origin_host = urlsplit(origin).netloc.lower()
            host = (request.host or "").lower()
            if origin_host and origin_host != host:
                return jsonify({"error": "Noto'g'ri Origin"}), 403


@app.after_request
def add_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(self), geolocation=(), microphone=()")
    return response


init_db()


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "5000")),
        debug=False,
    )
