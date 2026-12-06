const app = document.querySelector("#app");
const toastRegion = document.querySelector("#toast-region");
const state = {
    user: null,
    csrf: "",
    demoMode: false,
    view: "dashboard",
    dashboard: null,
    interviewId: null,
    activeIndex: 0,
    interview: null,
    lastEvaluation: null,
    lastEvaluatedIndex: -1,
    timer: null,
    secondsLeft: 0,
    timerInterviewId: null,
    interviewDeadline: null,
    chart: null,
    loading: false,
    answerSubmitting: false,
    autoTerminateRequested: false,
    autoTerminationInProgress: false,
};

const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));
const initials = (name = "") => name.split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();
const icon = (name, size = 18) => `<i data-lucide="${name}" width="${size}" height="${size}"></i>`;
const formatDate = (value) => value ? new Date(value.replace(" ", "T") + (value.includes("Z") || value.includes("+") ? "" : "Z")).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—";

async function api(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (options.method && options.method !== "GET") headers["X-CSRF-Token"] = state.csrf;
    const response = await fetch(path, { ...options, headers, body: options.body ? JSON.stringify(options.body) : undefined });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
    return data;
}

function toast(message, type = "info") {
    const element = document.createElement("div");
    element.className = `toast toast-${type}`;
    element.textContent = message;
    toastRegion.append(element);
    window.setTimeout(() => element.remove(), 4200);
}

let interviewWasHidden = false;
let interviewTabSwitches = 0;
let trackedInterviewId = null;
document.addEventListener("visibilitychange", () => {
    if (state.view !== "interview") {
        interviewWasHidden = false;
        return;
    }
    if (state.autoTerminationInProgress || state.autoTerminateRequested) return;
    if (trackedInterviewId !== state.interviewId) {
        trackedInterviewId = state.interviewId;
        interviewTabSwitches = 0;
    }
    if (document.hidden) {
        interviewWasHidden = true;
    } else if (interviewWasHidden) {
        interviewWasHidden = false;
        interviewTabSwitches += 1;
        if (interviewTabSwitches < 3) {
            toast(`Tab switch ${interviewTabSwitches} of 3. Please stay focused on your interview.`);
        } else if (interviewTabSwitches === 3) {
            toast("Warning: you have used all 3 tab switches. Please stay on the interview tab.", "error");
        } else {
            toast("The 3 tab-switch limit has been exceeded. Your interview is terminating.", "error");
            if (state.answerSubmitting) {
                state.autoTerminateRequested = true;
            } else {
                terminateInterviewForTabLimit();
            }
        }
    }
});

async function terminateInterviewForTabLimit() {
    if (state.autoTerminationInProgress) return;
    state.autoTerminationInProgress = true;
    clearInterval(state.timer);
    const form = document.querySelector("#answer-form");
    const answer = form?.querySelector("textarea")?.value.trim() || "";
    try {
        await api(`/api/interviews/${state.interviewId}/terminate`, {
            method: "POST",
            body: { index: state.activeIndex, answer },
        });
        state.view = "dashboard";
        toast("Interview terminated after exceeding the tab-switch limit.", "error");
        await openDashboard();
    } catch (error) {
        toast(error.message, "error");
    } finally {
        state.autoTerminationInProgress = false;
    }
}

function renderIcons() {
    if (window.lucide) window.lucide.createIcons();
}

function setLoading(button, loading, label = "Working...") {
    if (!button) return;
    button.disabled = loading;
    if (loading) {
        button.dataset.original = button.innerHTML;
        button.innerHTML = `<span class="spinner"></span>${label}`;
    } else if (button.dataset.original) {
        button.innerHTML = button.dataset.original;
    }
}

function renderAuth(mode = "login", error = "") {
    state.view = "auth";
    const resetToken = new URLSearchParams(location.search).get("reset");
    if (resetToken) mode = "reset";
    const forms = {
        login: `<form id="auth-form"><label>Email address<input name="email" type="email" autocomplete="email" placeholder="you@example.com" required /></label><label>Password<input name="password" type="password" autocomplete="current-password" placeholder="Your password" required /></label><button class="button button-primary button-wide" type="submit">Sign in ${icon("arrow-right", 17)}</button><button class="text-button forgot-link" type="button" data-auth-mode="forgot">Forgot password?</button></form>`,
        register: `<form id="auth-form"><label>Full name<input name="name" autocomplete="name" placeholder="Jordan Lee" minlength="2" required /></label><label>Email address<input name="email" type="email" autocomplete="email" placeholder="you@example.com" required /></label><label>Password<input name="password" type="password" autocomplete="new-password" minlength="10" placeholder="At least 10 characters" required /></label><button class="button button-primary button-wide" type="submit">Create account ${icon("arrow-right", 17)}</button></form>`,
        forgot: `<form id="auth-form"><p class="muted-copy">Enter the email address linked to your account. We’ll send you a secure reset link.</p><label>Email address<input name="email" type="email" autocomplete="email" placeholder="you@example.com" required /></label><button class="button button-primary button-wide" type="submit">Send reset link ${icon("send", 16)}</button><button class="text-button" type="button" data-auth-mode="login">Back to sign in</button></form>`,
        reset: `<form id="auth-form"><p class="muted-copy">Choose a new password with at least 10 characters.</p><label>New password<input name="password" type="password" autocomplete="new-password" minlength="10" required /></label><button class="button button-primary button-wide" type="submit">Update password ${icon("arrow-right", 17)}</button></form>`,
    };
    const title = { login: "Welcome back", register: "Create your account", forgot: "Reset your password", reset: "Choose a new password" }[mode];
    const subtitle = { login: "Your next great answer starts here.", register: "A little practice changes everything.", forgot: "We’ll help you get back in.", reset: "Secure your account with a new password." }[mode];
    app.innerHTML = `<main class="auth-shell"><section class="auth-aside"><a class="brand brand-light" href="/" aria-label="Interview Studio home"><span class="brand-mark">${icon("audio-lines", 21)}</span><span>interview<span class="brand-dot">.</span>studio</span></a><div class="auth-story"><span class="eyebrow eyebrow-light">PREPARE WITH PURPOSE</span><h1>Make your next<br />interview feel<br /><em>like a first.</em></h1><p>Thoughtful practice. Real feedback. A clearer picture of what you already bring.</p><div class="story-note"><span class="story-line"></span><span>Built for the work you want.</span></div></div><div class="auth-aside-foot">A better kind of interview practice.</div></section><section class="auth-main"><div class="auth-theme"><button class="icon-button" data-action="theme" title="Toggle dark mode" aria-label="Toggle dark mode">${icon("moon")}</button></div><div class="auth-card"><div class="auth-mobile-brand brand"><span class="brand-mark">${icon("audio-lines", 21)}</span><span>interview<span class="brand-dot">.</span>studio</span></div><span class="eyebrow">YOUR PRACTICE SPACE</span><h2>${title}</h2><p class="auth-subtitle">${subtitle}</p>${error ? `<div class="form-error">${escapeHtml(error)}</div>` : ""}<div id="auth-notice"></div>${forms[mode]}<p class="auth-switch">${mode === "register" ? `Already have an account? <button class="text-button" data-auth-mode="login">Sign in</button>` : mode === "login" ? `New here? <button class="text-button" data-auth-mode="register">Create an account</button>` : ""}</p></div><p class="auth-legal">By continuing, you agree to use this space for fair and honest practice.</p></section></main>`;
    renderIcons();
    const form = document.querySelector("#auth-form");
    form?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const button = form.querySelector("button[type=submit]");
        setLoading(button, true);
        const values = Object.fromEntries(new FormData(form));
        try {
            if (mode === "login" || mode === "register") {
                const result = await api(`/api/auth/${mode}`, { method: "POST", body: values });
                state.user = result.user;
                const sessionData = await api("/api/session");
                state.csrf = sessionData.csrf_token;
                state.demoMode = sessionData.demo_mode;
                await openDashboard();
            } else if (mode === "forgot") {
                const result = await api("/api/auth/forgot-password", { method: "POST", body: values });
                document.querySelector("#auth-notice").innerHTML = `<div class="form-success">${escapeHtml(result.message)}</div>`;
                form.reset();
            } else {
                const result = await api("/api/auth/reset-password", { method: "POST", body: { token: resetToken, password: values.password } });
                history.replaceState({}, "", "/");
                toast(result.message, "success");
                renderAuth("login");
            }
        } catch (error) {
            const notice = document.querySelector("#auth-notice");
            if (notice) notice.innerHTML = `<div class="form-error">${escapeHtml(error.message)}</div>`;
            else renderAuth(mode, error.message);
        } finally {
            setLoading(button, false);
        }
    });
}

function shell(content, active = state.view) {
    const adminLink = state.user?.role === "admin" ? `<button class="nav-link ${active === "admin" ? "active" : ""}" data-view="admin">${icon("shield-check")}<span>Admin</span></button>` : "";
    app.innerHTML = `<div class="app-shell"><aside class="sidebar"><a class="brand" href="#dashboard" data-view="dashboard"><span class="brand-mark">${icon("audio-lines", 21)}</span><span>interview<span class="brand-dot">.</span>studio</span></a><div class="workspace-label">WORKSPACE</div><nav class="main-nav"><button class="nav-link ${active === "dashboard" ? "active" : ""}" data-view="dashboard">${icon("layout-dashboard")}<span>Overview</span></button><button class="nav-link ${active === "history" ? "active" : ""}" data-view="history">${icon("history")}<span>Interview history</span></button><button class="nav-link ${active === "setup" ? "active" : ""}" data-view="setup">${icon("plus-circle")}<span>New practice</span></button>${adminLink}</nav><div class="sidebar-bottom"><div class="sidebar-tip"><span class="tip-icon">${icon("sparkles", 17)}</span><p><strong>Small steps add up.</strong><br />One thoughtful practice at a time.</p></div><button class="nav-link" data-action="theme">${icon(document.documentElement.dataset.theme === "dark" ? "sun" : "moon")}<span>${document.documentElement.dataset.theme === "dark" ? "Light appearance" : "Dark appearance"}</span></button><div class="user-menu"><div class="avatar">${escapeHtml(initials(state.user?.name))}</div><div class="user-meta"><strong>${escapeHtml(state.user?.name || "")}</strong><span>${escapeHtml(state.user?.email || "")}</span></div><button class="icon-button logout-button" data-action="logout" title="Sign out" aria-label="Sign out">${icon("log-out", 17)}</button></div></div></aside><main class="main-panel"><header class="topbar"><div class="mobile-brand brand"><span class="brand-mark">${icon("audio-lines", 18)}</span><span>interview<span class="brand-dot">.</span>studio</span></div><div class="breadcrumb"><span>Workspace</span><span class="breadcrumb-slash">/</span><strong>${active === "setup" ? "New practice" : active === "history" ? "Interview history" : active === "admin" ? "Admin" : active === "interview" ? "Interview in progress" : active === "result" ? "Interview report" : "Overview"}</strong></div><div class="topbar-actions"><span class="today-label">${new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span><button class="icon-button mobile-theme" data-action="theme" aria-label="Toggle dark mode">${icon(document.documentElement.dataset.theme === "dark" ? "sun" : "moon")}</button><div class="avatar avatar-small">${escapeHtml(initials(state.user?.name))}</div></div></header><section class="page-content">${content}</section></main></div>`;
    if (state.demoMode) {
        const notice = document.createElement("div");
        notice.className = "demo-mode-notice";
        notice.textContent = "OFFLINE DEMO · Questions use role-based templates; answer scores are simple heuristics, not AI evaluation.";
        document.querySelector(".page-content")?.prepend(notice);
    }
    renderIcons();
}

async function openDashboard() {
    state.view = "dashboard";
    try {
        state.dashboard = await api("/api/dashboard");
        renderDashboard();
    } catch (error) {
        toast(error.message, "error");
        renderAuth("login");
    }
}

function scoreRing(score) {
    return `<span class="score-ring" style="--score:${Number(score) || 0}"><span>${Math.round(Number(score) || 0)}<small>%</small></span></span>`;
}

function renderDashboard() {
    state.view = "dashboard";
    const data = state.dashboard || {};
    const recent = data.interviews || [];
    const average = data.average_score || 0;
    const completed = data.completed_count || 0;
    const greeting = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 18 ? "Good afternoon" : "Good evening";
    const trend = (data.trend || []).map((item) => item.score).join(", ");
    const recentRows = recent.length ? recent.slice(0, 4).map((item) => `<button class="history-row" data-open-interview="${item.id}"><span class="role-icon">${icon(item.interview_type === "HR" ? "heart-handshake" : item.interview_type === "Behavioral" ? "messages-square" : "code-2", 19)}</span><span class="history-main"><strong>${escapeHtml(item.job_role)}</strong><small>${escapeHtml(item.interview_type)} · ${formatDate(item.completed_at || item.created_at)}</small></span><span class="history-score ${item.status === "completed" ? "" : "score-pending"}">${item.status === "completed" ? `${Math.round(item.score)}%` : "In progress"}</span>${icon("chevron-right", 16)}</button>`).join("") : `<div class="empty-state"><span>${icon("notebook-pen", 25)}</span><strong>Your first practice is waiting.</strong><p>Start an interview to get a baseline and make your next session count.</p><button class="button button-secondary" data-view="setup">Set up a practice ${icon("arrow-right", 16)}</button></div>`;
    const topics = data.recommended_topics || [];
    shell(`<div class="page-heading"><div><span class="eyebrow">YOUR PRACTICE SPACE</span><h1>${greeting}, ${escapeHtml((state.user?.name || "there").split(" ")[0])}.</h1><p>Progress comes from showing up. Let’s make today count.</p></div><button class="button button-primary" data-view="setup">${icon("plus", 18)} Start an interview</button></div><div class="metric-grid"><article class="metric-card"><div class="metric-label">COMPLETED SESSIONS <span>${icon("check-circle-2", 17)}</span></div><div class="metric-value">${completed}<small>interviews</small></div><div class="metric-note">${completed ? "Each one is a step forward" : "Your first session is one click away"}</div></article><article class="metric-card metric-accent"><div class="metric-label">AVERAGE SCORE <span>${icon("chart-no-axes-column-increasing", 17)}</span></div><div class="metric-value">${average}<small>/ 100</small></div><div class="metric-note">${completed ? "Across your completed interviews" : "Your baseline starts here"}</div></article><article class="metric-card"><div class="metric-label">LATEST MOMENTUM <span>${icon("trending-up", 17)}</span></div><div class="metric-value">${trend ? `${Math.round(data.trend[data.trend.length - 1].score)}<small>%</small>` : "—"}</div><div class="metric-note">${trend ? "Your most recent interview" : "Complete a session to see your trend"}</div></article></div><div class="dashboard-grid"><section class="panel trend-panel"><div class="section-heading"><div><span class="eyebrow">YOUR DEVELOPMENT</span><h2>Performance over time</h2></div><span class="chart-legend"><i></i> Interview score</span></div><div class="chart-wrap">${completed ? `<canvas id="score-chart" role="img" aria-label="Interview scores over time"></canvas>` : `<div class="chart-empty"><div class="chart-empty-mark">${icon("chart-no-axes-combined", 23)}</div><strong>Your score trend will appear here</strong><span>Finish your first interview to start tracking growth.</span></div>`}</div></section><section class="panel focus-panel"><div class="section-heading"><div><span class="eyebrow">A GOOD PLACE TO START</span><h2>Topics to explore</h2></div><span class="tiny-spark">${icon("sparkles", 17)}</span></div><div class="topic-list">${topics.map((topic, index) => `<div class="topic-row"><span class="topic-index">0${index + 1}</span><span>${escapeHtml(topic)}</span>${icon("arrow-up-right", 15)}</div>`).join("")}</div><button class="quiet-link" data-view="setup">Practice a topic ${icon("arrow-right", 15)}</button></section></div><section class="panel recent-panel"><div class="section-heading"><div><span class="eyebrow">YOUR RECENT WORK</span><h2>Recent interviews</h2></div><button class="quiet-link" data-view="history">View history ${icon("arrow-right", 15)}</button></div><div class="history-list">${recentRows}</div></section>`, "dashboard");
    drawTrendChart(data.trend || []);
}

function drawTrendChart(rows) {
    const canvas = document.querySelector("#score-chart");
    if (!canvas || !window.Chart || !rows.length) return;
    state.chart?.destroy();
    const styles = getComputedStyle(document.documentElement);
    state.chart = new Chart(canvas, {
        type: "line",
        data: {
            labels: rows.map((row) => formatDate(row.completed_at)),
            datasets: [{ data: rows.map((row) => row.score), borderColor: styles.getPropertyValue("--accent").trim(), backgroundColor: "rgba(121, 102, 235, .09)", borderWidth: 2, fill: true, tension: 0.35, pointRadius: 4, pointHoverRadius: 6, pointBackgroundColor: styles.getPropertyValue("--surface").trim(), pointBorderColor: styles.getPropertyValue("--accent").trim(), pointBorderWidth: 2 }],
        },
        options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { displayColors: false, callbacks: { label: (context) => ` ${context.parsed.y}%` } } }, scales: { y: { min: 0, max: 100, ticks: { stepSize: 25, color: styles.getPropertyValue("--muted").trim(), font: { family: "DM Sans" } }, grid: { color: styles.getPropertyValue("--line").trim() }, border: { display: false } }, x: { ticks: { color: styles.getPropertyValue("--muted").trim(), font: { family: "DM Sans" }, maxRotation: 0, autoSkip: true }, grid: { display: false }, border: { display: false } } } },
    });
}

function renderSetup() {
    state.view = "setup";
    shell(`<div class="page-heading"><div><span class="eyebrow">MAKE IT YOURS</span><h1>Set up your practice.</h1><p>Choose a focus and the AI interviewer will shape each question around you.</p></div></div><div class="setup-layout"><form id="setup-form" class="panel setup-form"><div class="form-section-title"><span class="step-number">01</span><div><h2>Choose your focus</h2><p>We’ll tailor the questions to your next step.</p></div></div><div class="field-grid"><label>Job role<select name="job_role" required><option>Python Developer</option><option>Java Developer</option><option>Full Stack Developer</option><option>Frontend Developer</option><option>Backend Developer</option><option>Data Analyst</option><option>Software Engineer</option><option>Product Manager</option><option>UX Designer</option><option>Other</option></select></label><label>Interview type<select name="interview_type" required><option>Technical</option><option>HR</option><option>Behavioral</option></select></label><label>Difficulty<select name="difficulty" required><option>Easy</option><option selected>Medium</option><option>Hard</option></select></label><label>Experience level<select name="experience" required><option>Fresher</option><option>Experienced</option></select></label></div><div class="form-section-title form-section-spaced"><span class="step-number">02</span><div><h2>Set your pace</h2><p>Choose a session length that works for you.</p></div></div><div class="choice-row"><span class="choice-label">Questions</span><div class="segmented-control">${[5, 10, 15, 20].map((number, index) => `<label><input type="radio" name="question_count" value="${number}" ${index === 0 ? "checked" : ""} /><span>${number}</span></label>`).join("")}</div></div><div class="choice-row"><span class="choice-label">Time</span><div class="segmented-control">${[15, 30, 45].map((number, index) => `<label><input type="radio" name="duration_minutes" value="${number}" ${index === 0 ? "checked" : ""} /><span>${number} min</span></label>`).join("")}</div></div><div class="setup-note">${icon("sparkles", 17)} <span>Each question is generated for your role and adapts to your answers.</span></div><button class="button button-primary button-wide" type="submit">${icon("play", 17)} Begin interview</button></form><aside class="setup-aside"><div class="setup-aside-art"><span class="orbit orbit-one"></span><span class="orbit orbit-two"></span><span class="setup-art-icon">${icon("messages-square", 29)}</span><span class="art-spark art-spark-one">✳</span><span class="art-spark art-spark-two">✦</span></div><span class="eyebrow">A LITTLE PREPARATION GOES A LONG WAY</span><h2>Show up as yourself.<br />Leave with a plan.</h2><p>Get a clear, kind assessment of your answers, plus practical feedback to carry into your next conversation.</p><div class="setup-points"><span>${icon("check", 15)} AI questions built around your role</span><span>${icon("check", 15)} Useful feedback after every answer</span><span>${icon("check", 15)} Progress saved to your history</span></div></aside></div>`, "setup");
    if (state.demoMode) {
        const firstPoint = document.querySelector(".setup-points span");
        const setupNote = document.querySelector(".setup-note span");
        if (firstPoint) firstPoint.innerHTML = `${icon("check", 15)} Offline demo questions tailored to your role`;
        if (setupNote) setupNote.textContent = "Demo feedback uses simple text heuristics. Add OPENAI_API_KEY for AI-generated questions and evaluation.";
    }
    document.querySelector("#setup-form")?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = form.querySelector("button[type=submit]");
        setLoading(button, true, "Preparing your interview...");
        try {
            const values = Object.fromEntries(new FormData(form));
            values.question_count = Number(values.question_count);
            values.duration_minutes = Number(values.duration_minutes);
            const result = await api("/api/interviews/start", { method: "POST", body: values });
            state.interviewId = result.id;
            state.activeIndex = 0;
            state.view = "interview";
            await loadInterview(result.id);
        } catch (error) {
            toast(error.message, "error");
            setLoading(button, false);
        }
    });
}

async function loadInterview(id, index = 0) {
    try {
        const result = await api(`/api/interviews/${id}`);
        state.interview = result.interview;
        state.activeIndex = Math.min(index, result.interview.payload.items.length - 1);
        renderInterview();
    } catch (error) {
        toast(error.message, "error");
        state.view = "dashboard";
        await openDashboard();
    }
}

function renderInterview() {
    state.view = "interview";
    clearInterval(state.timer);
    const interview = state.interview;
    const items = interview.payload.items;
    const index = state.activeIndex;
    const item = items[index];
    if (state.timerInterviewId !== state.interviewId) {
        state.timerInterviewId = state.interviewId;
        state.interviewDeadline = Date.now() + interview.duration_minutes * 60 * 1000;
    }
    const answeredCount = items.filter((entry) => entry.answer !== undefined).length;
    const secondsRemaining = Math.max(0, Math.ceil((state.interviewDeadline - Date.now()) / 1000));
    const time = `${String(Math.floor(secondsRemaining / 60)).padStart(2, "0")}:${String(secondsRemaining % 60).padStart(2, "0")}`;
    shell(`<div class="interview-topline"><button class="quiet-link" data-action="leave-interview">${icon("arrow-left", 16)} Exit practice</button><span class="interview-meta">${escapeHtml(interview.job_role)} <i></i> ${escapeHtml(interview.interview_type)}</span><span class="interview-timer" id="timer-display">${icon("timer", 16)} ${time}</span></div><div class="interview-progress"><div class="progress-copy"><span>QUESTION <strong>${index + 1}</strong> <span class="progress-divider">/</span> ${interview.question_count}</span><span>${answeredCount} answered</span></div><div class="progress-track"><span style="width:${Math.min(100, answeredCount / interview.question_count * 100)}%"></span></div></div><section class="interview-content"><div class="question-label"><span class="question-number">${String(index + 1).padStart(2, "0")}</span><span class="eyebrow">${escapeHtml(item.category || interview.interview_type)} QUESTION</span><span class="difficulty-label">${escapeHtml(interview.difficulty)}</span></div><h1 class="interview-question">${escapeHtml(item.question)}</h1><p class="question-hint">Take a moment to gather your thoughts. A clear, structured answer is a great place to start.</p><form id="answer-form"><label class="sr-only" for="answer-input">Your answer</label><textarea id="answer-input" name="answer" maxlength="12000" placeholder="Type your answer here..." required>${escapeHtml(item.answer || "")}</textarea><div class="answer-tools"><span id="word-count">${(item.answer || "").trim().split(/\s+/).filter(Boolean).length} words</span><button class="voice-button" type="button" data-action="voice" title="Dictate your answer">${icon("mic", 16)} <span>Answer by voice</span></button></div><div id="evaluation-slot">${item.evaluation ? evaluationCard(item.evaluation) : ""}</div><div class="interview-actions"><button class="button button-quiet" type="button" data-action="previous-question" ${index === 0 ? "disabled" : ""}>${icon("arrow-left", 17)} Previous</button><button class="button button-primary" type="submit" ${item.evaluation && index === items.length - 1 && interview.status === "completed" ? "disabled" : ""}>${item.evaluation ? index + 1 === interview.question_count ? "Finish interview" : "Save & continue" : index + 1 === interview.question_count ? "Submit & finish" : "Submit & continue"} ${icon("arrow-right", 17)}</button></div></form></section>`, "interview");
    if (state.lastEvaluation && state.lastEvaluatedIndex === state.activeIndex - 1) {
        const feedback = document.createElement("div");
        feedback.className = "previous-answer-feedback";
        feedback.innerHTML = `<span class="eyebrow">FEEDBACK FOR QUESTION ${state.lastEvaluatedIndex + 1}</span>${evaluationCard(state.lastEvaluation)}`;
        document.querySelector("#answer-form").before(feedback);
    }
    const textarea = document.querySelector("#answer-input");
    textarea?.addEventListener("input", () => {
        const words = textarea.value.trim().split(/\s+/).filter(Boolean).length;
        document.querySelector("#word-count").textContent = `${words} ${words === 1 ? "word" : "words"}`;
    });
    document.querySelector("#answer-form")?.addEventListener("submit", (event) => submitCurrentAnswer(event, state.secondsLeft <= 0));
    startTimer();
}

function evaluationCard(evaluation) {
    const dimensions = [["Technical", evaluation.technical_knowledge], ["Communication", evaluation.communication], ["Accuracy", evaluation.accuracy], ["Problem solving", evaluation.problem_solving], ["Confidence", evaluation.confidence], ["Relevance", evaluation.relevance]];
    return `<div class="evaluation-card"><div class="evaluation-title">${icon("sparkles", 16)} <strong>Answer feedback</strong><span>${evaluation.demo_mode ? "Offline heuristic" : "AI assessment"}</span></div><div class="evaluation-scores">${dimensions.map(([label, score]) => `<div><span>${escapeHtml(label)}</span><strong>${Number(score).toFixed(1)}<small>/10</small></strong><div class="mini-track"><i style="width:${Math.max(0, Math.min(100, Number(score) * 10))}%"></i></div></div>`).join("")}</div><p>${escapeHtml(evaluation.feedback)}</p>${evaluation.suggestions?.length ? `<div class="evaluation-suggestion"><strong>Try next time</strong><span>${escapeHtml(evaluation.suggestions[0])}</span></div>` : ""}</div>`;
}

function startTimer() {
    const display = document.querySelector("#timer-display");
    const update = () => {
        if (!display?.isConnected) {
            clearInterval(state.timer);
            return;
        }
        state.secondsLeft = Math.max(0, Math.ceil((state.interviewDeadline - Date.now()) / 1000));
        const min = String(Math.floor(state.secondsLeft / 60)).padStart(2, "0");
        const sec = String(state.secondsLeft % 60).padStart(2, "0");
        display.innerHTML = `${icon("timer", 16)} ${min}:${sec}`;
        display.classList.toggle("timer-low", state.secondsLeft <= 30);
        if (window.lucide) window.lucide.createIcons({ nodes: [display] });
        if (state.secondsLeft <= 0) {
            clearInterval(state.timer);
            const form = document.querySelector("#answer-form");
            if (form) submitCurrentAnswer({ preventDefault() { }, currentTarget: form }, true);
            return;
        }
    };
    update();
    if (state.secondsLeft > 0) state.timer = window.setInterval(update, 1000);
}

async function submitCurrentAnswer(event, finalize = false) {
    event.preventDefault();
    const form = event.currentTarget || document.querySelector("#answer-form");
    if (!form || state.answerSubmitting) return;
    const answer = form.querySelector("textarea").value.trim();
    if (!answer && !finalize) return toast("Write or dictate an answer before continuing.", "error");
    state.answerSubmitting = true;
    const button = form.querySelector("button[type=submit]");
    setLoading(button, true, "Evaluating your answer...");
    try {
        const result = await api(`/api/interviews/${state.interviewId}/answer`, { method: "POST", body: { index: state.activeIndex, answer, finalize } });
        if (result.timed_out) toast("Your interview has ended automatically.", "info");
        else toast("Answer evaluated. Your feedback is ready.", "success");
        if (result.complete) {
            state.view = "result";
            await loadInterview(state.interviewId);
            renderResult(state.interview);
        } else {
            state.lastEvaluation = result.evaluation;
            state.lastEvaluatedIndex = state.activeIndex;
            await loadInterview(state.interviewId, result.question_index);
            await openDashboardDataOnly();
        }
    } catch (error) {
        toast(error.message, "error");
        setLoading(button, false);
    } finally {
        state.answerSubmitting = false;
        const shouldAutoTerminate = state.autoTerminateRequested;
        state.autoTerminateRequested = false;
        if (shouldAutoTerminate) await terminateInterviewForTabLimit();
    }
}

async function openDashboardDataOnly() {
    try { state.dashboard = await api("/api/dashboard"); } catch { /* The interview view remains usable if analytics refresh fails. */ }
}

function renderResult(interview) {
    state.view = "result";
    clearInterval(state.timer);
    const result = interview.result;
    if (!result) return openHistory();
    const scoreRows = [["Technical skills", result.technical_score], ["Communication", result.communication_score], ["Confidence", result.confidence_score]];
    const list = (items) => items?.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : `<p class="muted-copy">No specific notes this time. Keep building on your practice.</p>`;
    shell(`<div class="page-heading result-heading"><div><span class="eyebrow">INTERVIEW COMPLETE</span><h1>Look how far you’ve come.</h1><p>${escapeHtml(interview.job_role)} · ${escapeHtml(interview.interview_type)} · ${formatDate(interview.completed_at)}</p></div><button class="button button-secondary" data-view="setup">${icon("rotate-ccw", 16)} Practice again</button></div><section class="result-overview panel"><div class="overall-score">${scoreRing(result.overall_score)}<div><span class="eyebrow">OVERALL SCORE</span><h2>${result.overall_score}<small>/100</small></h2><p>${result.overall_score >= 80 ? "A confident performance." : result.overall_score >= 60 ? "A solid foundation to build on." : "A valuable first step. Keep going."}</p></div></div><div class="score-breakdown">${scoreRows.map(([label, score]) => `<div class="score-break-row"><div><span>${label}</span><strong>${score}%</strong></div><div class="progress-track"><span style="width:${score}%"></span></div></div>`).join("")}</div></section><section class="panel feedback-panel"><span class="eyebrow">A NOTE FROM YOUR INTERVIEWER</span><div class="feedback-quote">${icon("quote", 21)}<p>${escapeHtml(result.feedback)}</p></div></section><div class="result-columns"><section class="panel result-list-panel"><div class="result-section-title">${icon("sparkles", 17)}<h2>Strengths</h2></div>${list(result.strengths)}</section><section class="panel result-list-panel"><div class="result-section-title result-warn">${icon("focus", 17)}<h2>Areas to improve</h2></div>${list(result.areas_to_improve?.length ? result.areas_to_improve : result.weaknesses)}</section><section class="panel result-list-panel"><div class="result-section-title result-topics">${icon("book-open-check", 17)}<h2>Recommended topics</h2></div>${list(result.recommended_topics)}</section></div><section class="panel answer-review"><div class="section-heading"><div><span class="eyebrow">QUESTION BY QUESTION</span><h2>Your answer review</h2></div></div>${interview.payload.items.map((item, index) => `<details class="review-item"><summary><span class="review-index">${String(index + 1).padStart(2, "0")}</span><span>${escapeHtml(item.question)}</span>${scoreRing(Math.round(Object.values(item.evaluation || {}).filter((value) => typeof value === "number").reduce((sum, score) => sum + score, 0) / 6 * 10))}${icon("chevron-down", 16)}</summary><div class="review-answer"><strong>Your answer</strong><p>${escapeHtml(item.answer || "No answer recorded.")}</p>${item.evaluation ? evaluationCard(item.evaluation) : ""}</div></details>`).join("")}</section>`, "result");
}

async function openHistory() {
    state.view = "history";
    try {
        const data = await api("/api/interviews");
        const rows = data.interviews;
        const table = rows.length ? rows.map((item) => `<button class="history-table-row" data-open-interview="${item.id}"><span><strong>${escapeHtml(item.job_role)}</strong><small>${escapeHtml(item.interview_type)} · ${escapeHtml(item.difficulty)}</small></span><span>${formatDate(item.completed_at || item.created_at)}</span><span>${item.status === "completed" ? `<strong class="table-score">${Math.round(item.score)}%</strong>` : item.status === "terminated" ? `<span class="status-pill">Terminated</span>` : `<span class="status-pill">In progress</span>`}</span><span>${icon("arrow-up-right", 16)}</span></button>`).join("") : `<div class="empty-state"><span>${icon("history", 25)}</span><strong>Your interview history starts with your first session.</strong><p>Come back here to compare scores and revisit detailed feedback.</p><button class="button button-secondary" data-view="setup">Set up a practice ${icon("arrow-right", 16)}</button></div>`;
        shell(`<div class="page-heading"><div><span class="eyebrow">EVERY STEP COUNTS</span><h1>Interview history.</h1><p>Revisit your practice, notice the progress, and choose what to work on next.</p></div><button class="button button-primary" data-view="setup">${icon("plus", 17)} New interview</button></div><section class="panel history-table"><div class="history-table-head"><span>SESSION</span><span>DATE</span><span>RESULT</span><span></span></div>${table}</section>`, "history");
    } catch (error) { toast(error.message, "error"); }
}

function drawAdminTrend(rows) {
    const canvas = document.querySelector("#admin-score-chart");
    if (!canvas || !window.Chart || !rows.length) return;
    state.chart?.destroy();
    const styles = getComputedStyle(document.documentElement);
    state.chart = new Chart(canvas, {
        type: "line",
        data: {
            labels: rows.map((row) => row.day),
            datasets: [{ data: rows.map((row) => row.score), borderColor: styles.getPropertyValue("--accent").trim(), backgroundColor: "rgba(121, 102, 235, .09)", borderWidth: 2, fill: true, tension: 0.35, pointRadius: 3, pointBackgroundColor: styles.getPropertyValue("--surface").trim(), pointBorderColor: styles.getPropertyValue("--accent").trim(), pointBorderWidth: 2 }],
        },
        options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { displayColors: false, callbacks: { label: (context) => ` ${context.parsed.y}% average` } } }, scales: { y: { min: 0, max: 100, ticks: { stepSize: 25, color: styles.getPropertyValue("--muted").trim(), font: { family: "DM Sans" } }, grid: { color: styles.getPropertyValue("--line").trim() }, border: { display: false } }, x: { ticks: { color: styles.getPropertyValue("--muted").trim(), font: { family: "DM Sans" }, maxRotation: 0, autoSkip: true }, grid: { display: false }, border: { display: false } } } },
    });
}

async function openAdmin() {
    state.view = "admin";
    try {
        const data = await api("/api/admin/overview");
        const userRows = data.users.map((user) => `<div class="admin-row"><span><strong>${escapeHtml(user.name)}</strong><small>${escapeHtml(user.email)}</small></span><span>${user.interview_count} sessions</span><label class="sr-only" for="role-${user.id}">Role for ${escapeHtml(user.name)}</label><select id="role-${user.id}" data-user-role="${user.id}"><option value="user" ${user.role === "user" ? "selected" : ""}>User</option><option value="admin" ${user.role === "admin" ? "selected" : ""}>Admin</option></select><button class="icon-button danger-icon" data-delete-user="${user.id}" title="Delete user" aria-label="Delete ${escapeHtml(user.name)}">${icon("trash-2", 16)}</button></div>`).join("");
        const templateRows = data.templates.length ? data.templates.map((template) => `<div class="template-row"><span><strong>${escapeHtml(template.title)}</strong><small>${escapeHtml(template.job_role)} · ${escapeHtml(template.interview_type)}</small><p>${escapeHtml(template.guidance)}</p></span><button class="icon-button danger-icon" data-delete-template="${template.id}" title="Delete question guidance" aria-label="Delete ${escapeHtml(template.title)}">${icon("trash-2", 16)}</button></div>`).join("") : `<p class="empty-inline">No interview guidance added yet.</p>`;
        shell(`<div class="page-heading"><div><span class="eyebrow">CONTROL ROOM</span><h1>Admin overview.</h1><p>Manage access, monitor practice, and shape the interview guidance.</p></div></div><div class="metric-grid admin-metrics"><article class="metric-card"><div class="metric-label">REGISTERED USERS <span>${icon("users", 17)}</span></div><div class="metric-value">${data.totals.users}</div><div class="metric-note">All active accounts</div></article><article class="metric-card metric-accent"><div class="metric-label">INTERVIEWS STARTED <span>${icon("messages-square", 17)}</span></div><div class="metric-value">${data.totals.interviews}</div><div class="metric-note">All interview sessions</div></article><article class="metric-card"><div class="metric-label">COMPLETED <span>${icon("circle-check", 17)}</span></div><div class="metric-value">${data.totals.completed}</div><div class="metric-note">Finished and evaluated</div></article></div><div class="admin-grid"><section class="panel admin-panel"><div class="section-heading"><div><span class="eyebrow">ACCOUNT ACCESS</span><h2>User management</h2></div></div><div class="admin-list">${userRows}</div></section><section class="panel admin-panel"><div class="section-heading"><div><span class="eyebrow">AI INTERVIEW GUIDANCE</span><h2>Question management</h2></div></div><form id="template-form" class="template-form"><label>Title<input name="title" required placeholder="e.g. API design focus" /></label><div class="field-grid"><label>Job role<input name="job_role" required placeholder="Python Developer or All roles" /></label><label>Interview type<select name="interview_type"><option>Technical</option><option>HR</option><option>Behavioral</option></select></label></div><label>Guidance for AI<textarea name="guidance" maxlength="2000" required placeholder="Describe the themes and qualities to emphasize in generated questions."></textarea></label><button class="button button-secondary" type="submit">${icon("plus", 16)} Add guidance</button></form><div class="template-list">${templateRows}</div></section></div>`, "admin");
        const chartPanel = document.createElement("section");
        chartPanel.className = "panel admin-chart-panel";
        chartPanel.innerHTML = `<div class="section-heading"><div><span class="eyebrow">PLATFORM ANALYTICS</span><h2>Average interview score</h2></div><span class="chart-legend"><i></i> Daily average</span></div><div class="admin-chart-wrap">${data.scores.length ? `<canvas id="admin-score-chart" role="img" aria-label="Average interview scores per day"></canvas>` : `<div class="chart-empty"><strong>Completed interview scores will appear here</strong></div>`}</div>`;
        document.querySelector(".admin-grid").before(chartPanel);
        drawAdminTrend(data.scores || []);
        document.querySelector("#template-form")?.addEventListener("submit", async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            try {
                await api("/api/admin/templates", { method: "POST", body: Object.fromEntries(new FormData(form)) });
                toast("Question guidance added.", "success");
                await openAdmin();
            } catch (error) { toast(error.message, "error"); }
        });
    } catch (error) { toast(error.message, "error"); }
}

async function openInterview(id) {
    state.interviewId = Number(id);
    try {
        const { interview } = await api(`/api/interviews/${id}`);
        state.interview = interview;
        if (interview.status === "completed") renderResult(interview);
        else if (interview.status === "terminated") toast("This interview was terminated and cannot be resumed.", "error");
        else loadInterview(id, interview.payload.current_index || 0);
    } catch (error) { toast(error.message, "error"); }
}

function changeTheme() {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("interview-studio-theme", next);
    if (state.view === "dashboard") drawTrendChart(state.dashboard?.trend || []);
    if (state.user && state.view !== "interview" && state.view !== "result") {
        const current = state.view;
        if (current === "dashboard") renderDashboard();
        if (current === "setup") renderSetup();
        if (current === "history") openHistory();
        if (current === "admin") openAdmin();
    } else if (!state.user && state.view === "auth") renderAuth("login");
}

app.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-view], [data-action], [data-auth-mode], [data-open-interview], [data-delete-user], [data-delete-template], [data-user-role]");
    if (!target) return;
    if (target.dataset.authMode) return renderAuth(target.dataset.authMode);
    if (target.dataset.view) {
        const view = target.dataset.view;
        if (view === "dashboard") return openDashboard();
        if (view === "setup") return renderSetup();
        if (view === "history") return openHistory();
        if (view === "admin") return openAdmin();
    }
    if (target.dataset.openInterview) return openInterview(target.dataset.openInterview);
    if (target.dataset.action === "theme") return changeTheme();
    if (target.dataset.action === "logout") {
        try { await api("/api/auth/logout", { method: "POST" }); } catch { /* Clear local state even if the session has expired. */ }
        state.user = null;
        renderAuth("login");
    }
    if (target.dataset.action === "leave-interview") {
        if (confirm("Leave this interview? Your progress is saved.")) openDashboard();
    }
    if (target.dataset.action === "previous-question") {
        if (state.activeIndex > 0) await loadInterview(state.interviewId, state.activeIndex - 1);
    }
    if (target.dataset.action === "voice") {
        if (target._recognition) target._recognition.stop();
        else startVoiceInput(target);
    }
    if (target.dataset.deleteUser && confirm("Delete this user and their interview history? This cannot be undone.")) {
        try { await api(`/api/admin/users/${target.dataset.deleteUser}`, { method: "DELETE" }); toast("User deleted.", "success"); await openAdmin(); } catch (error) { toast(error.message, "error"); }
    }
    if (target.dataset.deleteTemplate && confirm("Remove this AI question guidance?")) {
        try { await api(`/api/admin/templates/${target.dataset.deleteTemplate}`, { method: "DELETE" }); toast("Question guidance removed.", "success"); await openAdmin(); } catch (error) { toast(error.message, "error"); }
    }
});

app.addEventListener("change", async (event) => {
    if (!event.target.matches("[data-user-role]")) return;
    try {
        await api(`/api/admin/users/${event.target.dataset.userRole}`, { method: "PATCH", body: { role: event.target.value } });
        toast("User role updated.", "success");
    } catch (error) { toast(error.message, "error"); await openAdmin(); }
});

async function startVoiceInput(button) {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return toast("Voice input is not supported in this browser. Try a current version of Chrome or Edge.", "error");
    const textarea = document.querySelector("#answer-input");
    const baseAnswer = textarea.value.trim();
    const original = button.innerHTML;
    const recognition = new Recognition();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true;
    recognition.continuous = true;
    button.classList.add("recording");
    button._recognition = recognition;
    button.innerHTML = `${icon("audio-lines", 16)} <span>Listening...</span>`;
    let transcript = "";
    recognition.onresult = (event) => {
        transcript = Array.from(event.results).map((result) => result[0].transcript).join(" ");
        textarea.value = `${baseAnswer}${baseAnswer && transcript ? " " : ""}${transcript}`;
        textarea.dispatchEvent(new Event("input"));
    };
    recognition.onerror = () => toast("Microphone input stopped. You can continue typing your answer.", "error");
    recognition.onend = () => { button.classList.remove("recording"); button._recognition = null; button.innerHTML = original; renderIcons(); };
    recognition.start();
}

document.documentElement.dataset.theme = localStorage.getItem("interview-studio-theme") || "light";
async function init() {
    try {
        const sessionData = await api("/api/session");
        state.csrf = sessionData.csrf_token;
        state.demoMode = sessionData.demo_mode;
        state.user = sessionData.user;
        if (new URLSearchParams(location.search).has("reset")) return renderAuth("reset");
        if (state.user) await openDashboard();
        else renderAuth("login");
    } catch {
        renderAuth("login", "The application could not connect. Refresh the page and try again.");
    }
}
init();