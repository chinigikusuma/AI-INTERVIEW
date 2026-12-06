import json
import os
import secrets
import smtplib
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from functools import wraps
from pathlib import Path
from urllib.parse import quote
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request, session
from werkzeug.security import check_password_hash, generate_password_hash

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("DATA_DIR", BASE_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DATABASE = Path(os.environ.get("DATABASE_PATH", DATA_DIR / "interviews.sqlite3"))
app = Flask(__name__)
app.config.update(
    SECRET_KEY=os.environ.get("SECRET_KEY", secrets.token_hex(32)),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "false").lower() == "true",
    PERMANENT_SESSION_LIFETIME=timedelta(days=7),
    MAX_CONTENT_LENGTH=64 * 1024,
)


@contextmanager
def get_db():
    connection = sqlite3.connect(DATABASE, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def init_db():
    with get_db() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS interviews (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                job_role TEXT NOT NULL,
                interview_type TEXT NOT NULL,
                difficulty TEXT NOT NULL,
                experience TEXT NOT NULL,
                question_count INTEGER NOT NULL,
                duration_minutes INTEGER NOT NULL,
                status TEXT NOT NULL DEFAULT 'in_progress',
                score REAL,
                payload_json TEXT NOT NULL,
                result_json TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                completed_at TEXT
            );
            CREATE TABLE IF NOT EXISTS password_resets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                token_hash TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                used INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS question_templates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                job_role TEXT NOT NULL,
                interview_type TEXT NOT NULL,
                guidance TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            """
        )


init_db()


def json_error(message, status=400):
    return jsonify({"error": message}), status


def current_user():
    user_id = session.get("user_id")
    if not user_id:
        return None
    with get_db() as db:
        return db.execute(
            "SELECT id, name, email, role, created_at FROM users WHERE id = ?", (user_id,)
        ).fetchone()


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not current_user():
            return json_error("Please sign in to continue.", 401)
        return view(*args, **kwargs)

    return wrapped


def admin_required(view):
    @wraps(view)
    @login_required
    def wrapped(*args, **kwargs):
        user = current_user()
        if user["role"] != "admin":
            return json_error("Administrator access is required.", 403)
        return view(*args, **kwargs)

    return wrapped


@app.before_request
def protect_mutations():
    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        expected = session.get("csrf_token")
        supplied = request.headers.get("X-CSRF-Token", "")
        if not expected or not secrets.compare_digest(expected, supplied):
            return json_error("Your session has expired. Refresh and try again.", 403)


def openai_api_key():
    api_key = os.environ.get("OPENAI_API_KEY")
    if not api_key:
        raise RuntimeError("AI interviews are not configured yet. Add OPENAI_API_KEY to .env.")
    return api_key


def ai_is_configured():
    return bool(os.environ.get("OPENAI_API_KEY", "").strip())


def ai_json(system_prompt, user_prompt):
    api_key = openai_api_key()
    body = json.dumps(
        {
            "model": os.environ.get("OPENAI_MODEL", "gpt-4o-mini"),
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0.7,
        }
    ).encode("utf-8")
    req = Request(
        "https://api.openai.com/v1/chat/completions",
        data=body,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(req, timeout=45) as response:
            response_data = json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        try:
            detail = json.loads(error.read().decode("utf-8")).get("error", {}).get("message", "")
        except (json.JSONDecodeError, AttributeError):
            detail = ""
        raise RuntimeError(detail or f"OpenAI API returned HTTP {error.code}.") from error
    except URLError as error:
        raise RuntimeError("Could not reach the OpenAI API. Check your internet connection and try again.") from error
    content = response_data.get("choices", [{}])[0].get("message", {}).get("content")
    if not content:
        raise RuntimeError("The AI service returned an empty response.")
    try:
        return json.loads(content)
    except json.JSONDecodeError as error:
        raise RuntimeError("The AI service returned an invalid response. Please try again.") from error


def create_demo_question(interview, prior_items):
    role = interview["job_role"]
    question_sets = {
        "Technical": [
            ("Problem solving", "How would you investigate a difficult production issue in a {role} project? Walk through your first checks and how you would verify a fix."),
            ("Technical knowledge", "Describe a design decision you might face as a {role}. What options would you compare, and what trade-offs matter?"),
            ("Testing", "How would you test a new feature for a {role} project, including edge cases and failure paths?"),
            ("Problem solving", "A feature is slower than expected in a {role} application. How would you find the bottleneck and decide what to improve?"),
            ("Technical knowledge", "How would you structure a maintainable solution to a changing requirement in a {role} codebase?"),
            ("Communication", "Explain a technical concept relevant to a {role} to a teammate who is new to the project."),
        ],
        "HR": [
            ("Communication", "What interests you about this {role}, and what strengths would you bring to the team?"),
            ("Self awareness", "Tell me about a piece of feedback that changed how you approach your work."),
            ("Motivation", "Describe a work or study goal you set for yourself and how you followed through."),
            ("Teamwork", "How do you handle a disagreement with a teammate when a deadline is approaching?"),
            ("Adaptability", "Tell me about a time you had to learn something unfamiliar to complete a task."),
        ],
        "Behavioral": [
            ("Teamwork", "Describe a time you collaborated with others to deliver a result. What did you contribute?"),
            ("Problem solving", "Tell me about a challenging problem you solved. How did you choose your approach?"),
            ("Adaptability", "Describe a time plans changed unexpectedly. How did you respond?"),
            ("Ownership", "Tell me about a mistake or setback and what you did to put it right."),
            ("Communication", "Describe a time you had to explain a complex idea clearly to another person."),
        ],
    }
    pool = question_sets.get(interview["interview_type"], question_sets["Technical"])
    category, template = pool[len(prior_items) % len(pool)]
    question = template.format(role=role)
    if prior_items and len(prior_items[-1].get("answer", "").split()) < 25:
        question = (
            f"Follow-up: Could you expand on your previous answer about "
            f"{prior_items[-1]['question']}? Add a concrete example and explain your reasoning."
        )
        category = "Follow-up"
    elif interview["difficulty"] == "Hard":
        question += " Include edge cases and trade-offs in your answer."
    elif interview["difficulty"] == "Easy":
        question += " A simple example is welcome."
    return {"question": question, "category": category}


def create_question(interview, prior_items, demo_mode=None):
    if demo_mode is None:
        demo_mode = not ai_is_configured()
    if demo_mode:
        return create_demo_question(interview, prior_items)
    templates = []
    with get_db() as db:
        templates = db.execute(
            "SELECT guidance FROM question_templates WHERE job_role = ? OR job_role = 'All roles' ORDER BY id DESC LIMIT 3",
            (interview["job_role"],),
        ).fetchall()
    guidance = "\n".join(item["guidance"] for item in templates)
    history = [
        {"question": item["question"], "answer": item.get("answer", "")}
        for item in prior_items
    ]
    data = ai_json(
        "You are an expert interviewer. Generate one original, concise interview question as JSON with keys question and category. Do not repeat previous questions. If prior answers reveal a useful gap, ask a relevant follow-up; otherwise continue with a distinct question. Keep it appropriate to the role, interview type, difficulty, and experience level. Do not include an answer.",
        json.dumps(
            {
                "job_role": interview["job_role"],
                "interview_type": interview["interview_type"],
                "difficulty": interview["difficulty"],
                "experience": interview["experience"],
                "question_number": len(prior_items) + 1,
                "previous_questions_and_answers": history,
                "admin_guidance": guidance,
            }
        ),
    )
    question = str(data.get("question", "")).strip()
    if not question:
        raise RuntimeError("The AI service did not return a question.")
    return {"question": question, "category": str(data.get("category", interview["interview_type"]))}


def evaluate_demo_answer(interview, item):
    answer = item.get("answer", "").strip()
    words = answer.lower().split()
    word_count = len(words)
    text = " ".join(words)
    technical_terms = ("test", "debug", "api", "database", "design", "error", "performance", "security", "trade-off", "tradeoff", "example")
    reasoning_terms = ("because", "first", "then", "therefore", "approach", "measure", "verify", "compare", "result")
    structure_terms = ("for example", "first", "then", "finally", "result")
    technical_hits = sum(term in text for term in technical_terms)
    reasoning_hits = sum(term in text for term in reasoning_terms)
    structure_hits = sum(term in text for term in structure_terms)
    role_tokens = [token.lower() for token in interview["job_role"].split() if len(token) > 3]
    role_hits = sum(token in text for token in role_tokens)
    length_points = min(4, word_count // 20)
    scores = {
        "technical_knowledge": min(10, 2 + length_points + min(4, technical_hits)),
        "communication": min(10, 3 + min(5, word_count // 18) + min(2, structure_hits)),
        "accuracy": min(10, 2 + min(4, word_count // 25) + min(4, technical_hits)),
        "problem_solving": min(10, 2 + min(4, word_count // 25) + min(4, reasoning_hits)),
        "confidence": max(1, min(10, 4 + min(4, word_count // 25) - int("maybe" in text or "i guess" in text))),
        "relevance": min(10, 3 + min(4, word_count // 22) + min(3, role_hits + int(bool(technical_hits)))),
    }
    strengths = []
    weaknesses = []
    suggestions = []
    if word_count >= 35:
        strengths.append("You gave enough detail for a more useful discussion.")
    if structure_hits:
        strengths.append("Your answer includes some structure or a concrete example.")
    if word_count < 35:
        weaknesses.append("The answer is brief, so it is difficult to assess your reasoning fully.")
        suggestions.append("Add context, the steps you took, and the outcome.")
    if not structure_hits:
        weaknesses.append("A clear example or step-by-step structure would make the answer stronger.")
        suggestions.append("Try a situation, action, and result structure where it fits.")
    if not strengths:
        strengths.append("You made an attempt and have a starting point to build on.")
    return {
        **scores,
        "strengths": strengths,
        "weaknesses": weaknesses,
        "suggestions": suggestions or ["Keep the answer focused and support key points with a specific example."],
        "feedback": "Offline demo feedback uses simple text heuristics; it is not an AI assessment or a measure of answer correctness.",
        "demo_mode": True,
    }


def evaluate_answer(interview, item):
    if interview.get("payload", {}).get("demo_mode", not ai_is_configured()):
        return evaluate_demo_answer(interview, item)
    data = ai_json(
        "Evaluate the candidate's answer fairly and constructively. Return valid JSON with numeric scores from 0 to 10 for technical_knowledge, communication, accuracy, problem_solving, confidence, and relevance; arrays strengths, weaknesses, suggestions; and a concise feedback string. Score only what the answer demonstrates. Be encouraging but specific.",
        json.dumps(
            {
                "job_role": interview["job_role"],
                "interview_type": interview["interview_type"],
                "difficulty": interview["difficulty"],
                "question": item["question"],
                "answer": item.get("answer", ""),
            }
        ),
    )
    keys = ("technical_knowledge", "communication", "accuracy", "problem_solving", "confidence", "relevance")
    for key in keys:
        try:
            data[key] = max(0, min(10, float(data.get(key, 0))))
        except (TypeError, ValueError):
            data[key] = 0
    for key in ("strengths", "weaknesses", "suggestions"):
        if not isinstance(data.get(key), list):
            data[key] = []
    data["feedback"] = str(data.get("feedback", "Review the scoring categories for specific guidance."))
    data["demo_mode"] = False
    return data


def interview_record(row):
    result = dict(row)
    result["payload"] = json.loads(result.pop("payload_json"))
    result["result"] = json.loads(result.pop("result_json")) if result.get("result_json") else None
    return result


def summarize_interview(interview, payload):
    evaluations = [item["evaluation"] for item in payload["items"] if item.get("evaluation")]
    categories = ("technical_knowledge", "communication", "accuracy", "problem_solving", "confidence", "relevance")
    averages = {
        key: round(sum(item[key] for item in evaluations) / max(1, len(evaluations)), 1)
        for key in categories
    }
    if payload.get("demo_mode"):
        notes = [note for item in evaluations for note in item.get("strengths", [])]
        improvements = [note for item in evaluations for note in item.get("weaknesses", [])]
        data = {
            "strengths": list(dict.fromkeys(notes))[:3],
            "weaknesses": list(dict.fromkeys(improvements))[:3],
            "areas_to_improve": list(dict.fromkeys(improvements))[:3],
            "recommended_topics": [f"{interview['job_role']} fundamentals", "Structured explanations", "Examples and trade-offs"],
            "feedback": "This offline demo report is based on simple text heuristics, not AI evaluation or verified technical correctness.",
            "demo_mode": True,
        }
        data["scores"] = averages
        data["overall_score"] = round(sum(averages.values()) / len(averages) * 10)
        data["technical_score"] = round((averages["technical_knowledge"] + averages["accuracy"] + averages["problem_solving"]) / 3 * 10)
        data["communication_score"] = round(averages["communication"] * 10)
        data["confidence_score"] = round(averages["confidence"] * 10)
        return data
    data = ai_json(
        "Create a concise, supportive interview report as JSON. Include arrays strengths, weaknesses, areas_to_improve, recommended_topics, and a feedback string. Ground it in the supplied answer evaluations and role. Avoid inventing facts.",
        json.dumps({"job_role": interview["job_role"], "interview_type": interview["interview_type"], "scores": averages, "evaluations": evaluations}),
    )
    for key in ("strengths", "weaknesses", "areas_to_improve", "recommended_topics"):
        if not isinstance(data.get(key), list):
            data[key] = []
    data["feedback"] = str(data.get("feedback", "Keep practicing and review the recommended topics."))
    data["scores"] = averages
    data["overall_score"] = round(sum(averages.values()) / len(averages) * 10)
    data["technical_score"] = round((averages["technical_knowledge"] + averages["accuracy"] + averages["problem_solving"]) / 3 * 10)
    data["communication_score"] = round(averages["communication"] * 10)
    data["confidence_score"] = round(averages["confidence"] * 10)
    data["demo_mode"] = False
    return data


def send_reset_email(email, link):
    host = os.environ.get("SMTP_HOST")
    if not host:
        raise RuntimeError("Password reset email is unavailable because SMTP is not configured.")
    message = EmailMessage()
    message["Subject"] = "Reset your Interview Studio password"
    message["From"] = os.environ.get("SMTP_FROM", f"Interview Studio <no-reply@{host}>")
    message["To"] = email
    message.set_content(f"Use this link within 30 minutes to reset your password:\n\n{link}\n")
    with smtplib.SMTP(host, int(os.environ.get("SMTP_PORT", "587")), timeout=10) as smtp:
        smtp.starttls()
        username = os.environ.get("SMTP_USERNAME")
        if username:
            smtp.login(username, os.environ.get("SMTP_PASSWORD", ""))
        smtp.send_message(message)


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/session")
def session_info():
    if not session.get("csrf_token"):
        session["csrf_token"] = secrets.token_urlsafe(32)
    user = current_user()
    return jsonify({"csrf_token": session["csrf_token"], "user": dict(user) if user else None, "demo_mode": not ai_is_configured()})


@app.post("/api/auth/register")
def register():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))
    if len(name) < 2 or len(name) > 80:
        return json_error("Name must be between 2 and 80 characters.")
    if "@" not in email or len(email) > 254:
        return json_error("Enter a valid email address.")
    if len(password) < 10:
        return json_error("Use a password with at least 10 characters.")
    admin_email = os.environ.get("ADMIN_EMAIL", "").strip().lower()
    try:
        with get_db() as db:
            cursor = db.execute(
                "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)",
                (name, email, generate_password_hash(password), "admin" if email == admin_email and admin_email else "user"),
            )
            user_id = cursor.lastrowid
    except sqlite3.IntegrityError:
        return json_error("An account with that email already exists.", 409)
    session.clear()
    session["user_id"] = user_id
    session["csrf_token"] = secrets.token_urlsafe(32)
    session.permanent = True
    return jsonify({"user": dict(current_user())}), 201


@app.post("/api/auth/login")
def login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))
    with get_db() as db:
        user = db.execute("SELECT id, password_hash FROM users WHERE email = ?", (email,)).fetchone()
    if not user or not check_password_hash(user["password_hash"], password):
        return json_error("Email or password is incorrect.", 401)
    session.clear()
    session["user_id"] = user["id"]
    session["csrf_token"] = secrets.token_urlsafe(32)
    session.permanent = True
    return jsonify({"user": dict(current_user())})


@app.post("/api/auth/logout")
@login_required
def logout():
    session.clear()
    return jsonify({"ok": True})


@app.post("/api/auth/forgot-password")
def forgot_password():
    if not os.environ.get("SMTP_HOST"):
        return json_error("Password reset email is not configured. Contact the administrator.", 503)
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    with get_db() as db:
        user = db.execute("SELECT id, email FROM users WHERE email = ?", (email,)).fetchone()
        if user:
            token = secrets.token_urlsafe(32)
            expires_at = (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat()
            db.execute("UPDATE password_resets SET used = 1 WHERE user_id = ?", (user["id"],))
            db.execute(
                "INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
                (user["id"], generate_password_hash(token), expires_at),
            )
    if user:
        reset_url = request.host_url.rstrip("/") + "/?reset=" + quote(token)
        try:
            send_reset_email(user["email"], reset_url)
        except (OSError, RuntimeError, smtplib.SMTPException):
            app.logger.exception("Password reset email could not be sent")
    return jsonify({"message": "If an account exists for that email, a password reset link is on its way."})


@app.post("/api/auth/reset-password")
def reset_password():
    data = request.get_json(silent=True) or {}
    token = str(data.get("token", ""))
    password = str(data.get("password", ""))
    if len(password) < 10:
        return json_error("Use a password with at least 10 characters.")
    with get_db() as db:
        resets = db.execute(
            "SELECT id, user_id, token_hash, expires_at FROM password_resets WHERE used = 0 ORDER BY id DESC"
        ).fetchall()
        matched = next((reset for reset in resets if check_password_hash(reset["token_hash"], token)), None)
        if not matched or datetime.fromisoformat(matched["expires_at"]) < datetime.now(timezone.utc):
            return json_error("This reset link is invalid or has expired.", 400)
        db.execute("UPDATE users SET password_hash = ? WHERE id = ?", (generate_password_hash(password), matched["user_id"]))
        db.execute("UPDATE password_resets SET used = 1 WHERE user_id = ?", (matched["user_id"],))
    return jsonify({"message": "Password updated. You can now sign in."})


@app.get("/api/dashboard")
@login_required
def dashboard():
    user = current_user()
    with get_db() as db:
        rows = db.execute(
            "SELECT id, job_role, interview_type, difficulty, score, status, created_at, completed_at FROM interviews WHERE user_id = ? AND status != 'terminated' ORDER BY id DESC LIMIT 8",
            (user["id"],),
        ).fetchall()
        stats = db.execute(
            "SELECT COUNT(*) AS completed, AVG(score) AS average FROM interviews WHERE user_id = ? AND status = 'completed'",
            (user["id"],),
        ).fetchone()
        trend = db.execute(
            "SELECT score, completed_at FROM interviews WHERE user_id = ? AND status = 'completed' ORDER BY id DESC LIMIT 8",
            (user["id"],),
        ).fetchall()
    return jsonify({
        "user": dict(user),
        "interviews": [dict(row) for row in rows],
        "completed_count": stats["completed"],
        "average_score": round(stats["average"] or 0),
        "trend": [dict(row) for row in reversed(trend)],
        "recommended_topics": ["Problem-solving patterns", "Clear, structured answers", "Role-specific fundamentals", "Behavioral STAR stories"],
    })


@app.post("/api/interviews/start")
@login_required
def start_interview():
    data = request.get_json(silent=True) or {}
    allowed = {
        "job_role": {"Python Developer", "Java Developer", "Full Stack Developer", "Frontend Developer", "Backend Developer", "Data Analyst", "Software Engineer", "Product Manager", "UX Designer", "Other"},
        "interview_type": {"Technical", "HR", "Behavioral"},
        "difficulty": {"Easy", "Medium", "Hard"},
        "experience": {"Fresher", "Experienced"},
        "question_count": {5, 10, 15, 20},
        "duration_minutes": {15, 30, 45},
    }
    values = {}
    for field in ("job_role", "interview_type", "difficulty", "experience"):
        values[field] = str(data.get(field, ""))
        if values[field] not in allowed[field]:
            return json_error(f"Choose a valid {field.replace('_', ' ')}.")
    try:
        values["question_count"] = int(data.get("question_count"))
        values["duration_minutes"] = int(data.get("duration_minutes"))
    except (TypeError, ValueError):
        return json_error("Choose a valid question count and duration.")
    if values["question_count"] not in allowed["question_count"] or values["duration_minutes"] not in allowed["duration_minutes"]:
        return json_error("Choose a valid question count and duration.")
    demo_mode = not ai_is_configured()
    try:
        initial_question = create_question(values, [], demo_mode=demo_mode)
    except Exception as error:
        app.logger.exception("Could not generate an interview question")
        return json_error(str(error) if isinstance(error, RuntimeError) else "The AI service could not generate a question. Please try again.", 503)
    payload = {"items": [initial_question], "current_index": 0, "demo_mode": demo_mode}
    user = current_user()
    with get_db() as db:
        cursor = db.execute(
            "INSERT INTO interviews (user_id, job_role, interview_type, difficulty, experience, question_count, duration_minutes, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (user["id"], values["job_role"], values["interview_type"], values["difficulty"], values["experience"], values["question_count"], values["duration_minutes"], json.dumps(payload)),
        )
        interview_id = cursor.lastrowid
    return jsonify({"id": interview_id, "question": initial_question, "question_index": 0, "demo_mode": demo_mode}), 201


@app.get("/api/interviews")
@login_required
def list_interviews():
    user = current_user()
    with get_db() as db:
        rows = db.execute(
            "SELECT id, job_role, interview_type, difficulty, score, status, created_at, completed_at FROM interviews WHERE user_id = ? ORDER BY id DESC",
            (user["id"],),
        ).fetchall()
    return jsonify({"interviews": [dict(row) for row in rows]})


def owned_interview(interview_id, user_id):
    with get_db() as db:
        row = db.execute("SELECT * FROM interviews WHERE id = ? AND user_id = ?", (interview_id, user_id)).fetchone()
    return interview_record(row) if row else None


@app.get("/api/interviews/<int:interview_id>")
@login_required
def get_interview(interview_id):
    interview = owned_interview(interview_id, current_user()["id"])
    if not interview:
        return json_error("Interview not found.", 404)
    return jsonify({"interview": interview})


@app.post("/api/interviews/<int:interview_id>/terminate")
@login_required
def terminate_interview(interview_id):
    user = current_user()
    interview = owned_interview(interview_id, user["id"])
    if not interview:
        return json_error("Interview not found.", 404)
    if interview["status"] == "terminated":
        return jsonify({"terminated": True})
    data = request.get_json(silent=True) or {}
    payload = interview["payload"]
    answer = str(data.get("answer", "")).strip()
    try:
        index = int(data.get("index", payload.get("current_index", 0)))
    except (TypeError, ValueError):
        index = -1
    if answer and len(answer) <= 12000 and 0 <= index < len(payload["items"]):
        payload["items"][index]["answer"] = answer
    terminated_at = datetime.now(timezone.utc).isoformat()
    with get_db() as db:
        db.execute(
            "UPDATE interviews SET payload_json = ?, result_json = NULL, score = NULL, status = 'terminated', completed_at = ? WHERE id = ?",
            (json.dumps(payload), terminated_at, interview_id),
        )
    return jsonify({"terminated": True})


@app.post("/api/interviews/<int:interview_id>/answer")
@login_required
def submit_answer(interview_id):
    user = current_user()
    interview = owned_interview(interview_id, user["id"])
    if not interview:
        return json_error("Interview not found.", 404)
    if interview["status"] != "in_progress":
        return json_error("This interview has already ended.", 409)
    data = request.get_json(silent=True) or {}
    answer = str(data.get("answer", "")).strip()
    try:
        index = int(data.get("index", -1))
    except (TypeError, ValueError):
        return json_error("Invalid question index.")
    payload = interview["payload"]
    if index < 0 or index >= len(payload["items"]) or len(answer) > 12000:
        return json_error("Answer or question index is invalid.")
    finalize = data.get("finalize") is True
    item = payload["items"][index]
    item["answer"] = answer
    if answer or not finalize:
        try:
            item["evaluation"] = evaluate_answer(interview, item)
        except Exception as error:
            app.logger.exception("Could not evaluate an interview answer")
            return json_error(str(error) if isinstance(error, RuntimeError) else "The AI service could not evaluate this answer. Please try again.", 503)
    else:
        item.pop("evaluation", None)
    next_index = index + 1
    if next_index < interview["question_count"] and not finalize:
        if next_index >= len(payload["items"]):
            try:
                payload["items"].append(create_question(interview, payload["items"][:next_index], demo_mode=payload.get("demo_mode", not ai_is_configured())))
            except Exception as error:
                app.logger.exception("Could not generate the next interview question")
                return json_error(str(error) if isinstance(error, RuntimeError) else "The next question could not be generated. Your answer has not been saved.", 503)
        payload["current_index"] = next_index
        with get_db() as db:
            db.execute("UPDATE interviews SET payload_json = ? WHERE id = ?", (json.dumps(payload), interview_id))
        return jsonify({"evaluation": item["evaluation"], "question": payload["items"][next_index], "question_index": next_index, "complete": False})
    if not finalize and any(not entry.get("answer") and entry is not item for entry in payload["items"][:interview["question_count"]]):
        return json_error("Complete every question before finishing.")
    try:
        result = summarize_interview(interview, payload)
    except Exception as error:
        app.logger.exception("Could not create an interview report")
        return json_error(str(error) if isinstance(error, RuntimeError) else "The AI service could not prepare your report. Please try again.", 503)
    completed_at = datetime.now(timezone.utc).isoformat()
    payload["current_index"] = index
    with get_db() as db:
        db.execute(
            "UPDATE interviews SET payload_json = ?, result_json = ?, score = ?, status = 'completed', completed_at = ? WHERE id = ?",
            (json.dumps(payload), json.dumps(result), result["overall_score"], completed_at, interview_id),
        )
    return jsonify({"evaluation": item.get("evaluation"), "complete": True, "result": result, "timed_out": finalize})


@app.get("/api/admin/overview")
@admin_required
def admin_overview():
    with get_db() as db:
        totals = db.execute(
            "SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM interviews) AS interviews, (SELECT COUNT(*) FROM interviews WHERE status = 'completed') AS completed"
        ).fetchone()
        users = db.execute(
            "SELECT u.id, u.name, u.email, u.role, u.created_at, COUNT(i.id) AS interview_count FROM users u LEFT JOIN interviews i ON i.user_id = u.id GROUP BY u.id ORDER BY u.id DESC LIMIT 100"
        ).fetchall()
        templates = db.execute("SELECT * FROM question_templates ORDER BY id DESC").fetchall()
        scores = db.execute(
            "SELECT date(completed_at) AS day, ROUND(AVG(score)) AS score FROM interviews WHERE status = 'completed' GROUP BY date(completed_at) ORDER BY day DESC LIMIT 30"
        ).fetchall()
    return jsonify({"totals": dict(totals), "users": [dict(row) for row in users], "templates": [dict(row) for row in templates], "scores": [dict(row) for row in reversed(scores)]})


@app.patch("/api/admin/users/<int:user_id>")
@admin_required
def update_user(user_id):
    data = request.get_json(silent=True) or {}
    role = data.get("role")
    if role not in {"user", "admin"}:
        return json_error("Choose a valid account role.")
    if user_id == current_user()["id"] and role != "admin":
        return json_error("You cannot remove your own administrator access.")
    with get_db() as db:
        cursor = db.execute("UPDATE users SET role = ? WHERE id = ?", (role, user_id))
    if not cursor.rowcount:
        return json_error("User not found.", 404)
    return jsonify({"ok": True})


@app.delete("/api/admin/users/<int:user_id>")
@admin_required
def delete_user(user_id):
    if user_id == current_user()["id"]:
        return json_error("You cannot delete your own account.")
    with get_db() as db:
        cursor = db.execute("DELETE FROM users WHERE id = ?", (user_id,))
    if not cursor.rowcount:
        return json_error("User not found.", 404)
    return jsonify({"ok": True})


@app.post("/api/admin/templates")
@admin_required
def create_template():
    data = request.get_json(silent=True) or {}
    title = str(data.get("title", "")).strip()
    role = str(data.get("job_role", "")).strip()
    interview_type = str(data.get("interview_type", "")).strip()
    guidance = str(data.get("guidance", "")).strip()
    if not all((title, role, interview_type, guidance)) or len(guidance) > 2000:
        return json_error("Complete all fields. Guidance must be under 2,000 characters.")
    with get_db() as db:
        cursor = db.execute(
            "INSERT INTO question_templates (title, job_role, interview_type, guidance) VALUES (?, ?, ?, ?)",
            (title[:100], role[:80], interview_type[:40], guidance),
        )
        template_id = cursor.lastrowid
    return jsonify({"id": template_id}), 201


@app.delete("/api/admin/templates/<int:template_id>")
@admin_required
def delete_template(template_id):
    with get_db() as db:
        cursor = db.execute("DELETE FROM question_templates WHERE id = ?", (template_id,))
    if not cursor.rowcount:
        return json_error("Question guidance not found.", 404)
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5000")), debug=os.environ.get("FLASK_DEBUG", "false").lower() == "true")