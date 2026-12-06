<<<<<<< HEAD
# Interview Studio

A responsive interview-practice platform built with Flask, SQLite, and the OpenAI API. It includes account registration and login, password reset email support, adaptive AI interview questions, per-answer evaluation, saved interview reports, performance history, speech input, and an administrator workspace.

## Requirements

- Python 3.10 or newer
- An OpenAI API key for AI-generated interview questions and evaluation (optional for offline demo mode)
- SMTP credentials to send password reset emails

## Run locally

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

Edit `.env` and set `SECRET_KEY` to a long random value. Add `OPENAI_API_KEY` for AI-generated interviews; without it, the app uses a clearly labeled offline demo mode with role-based question templates and heuristic feedback. Set `ADMIN_EMAIL` to the email address that should receive administrator access when registering. Configure the `SMTP_*` settings to enable password reset emails. Then start the app through Django:

```powershell
python manage.py runserver
```

Open http://127.0.0.1:8000. Django serves the existing Flask interview app and API through its WSGI entry point; the Django admin remains at `/admin/`. Alternatively, `python app.py` starts the Flask app directly on port 5000. SQLite data is stored in `data/interviews.sqlite3` by default. Keep `.env` private and set `COOKIE_SECURE=true` when serving the application over HTTPS.

## Notes

- With `OPENAI_API_KEY` configured, questions, answer evaluations, and reports are generated through OpenAI. The selected model can be changed with `OPENAI_MODEL`.
- Without an API key, interviews run in offline demo mode. Its prompts use local templates and its scoring is a simple text heuristic, not AI evaluation or a measure of technical correctness.
- Password reset links are single-use and expire after 30 minutes. SMTP is required for delivery.
- The first account registered with the configured `ADMIN_EMAIL` gets administrator access. Admins can manage user roles and add or remove question guidance used in AI prompts.
- Speech input uses the browser Web Speech API and depends on browser support and microphone permission. Typed answers work in all supported browsers.
- The app uses Flask's built-in signed cookie sessions. For production, use a stable secret, HTTPS, a production WSGI server, rate limiting, backups, and appropriate privacy disclosures for AI processing.
=======
# AI-INTERVIEW
>>>>>>> 28f5001b1a0055a8e814903384dbcd92bf1a5c54
