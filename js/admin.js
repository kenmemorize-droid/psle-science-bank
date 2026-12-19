// Admin panel: shown instead of the student home when an admin account signs in.
// Lists the students (accounts are made with tools/students.py), sets the daily streak goal
// for everyone and for each student, and opens one student's profile: summary, streak,
// pentagon, answers per day, marks by topic and recent answers.
// Everything is read with the admin's own sign-in; the database's rules let only an admin
// read other students' answers and change app_config.
import * as L from "./logic.js";
import { radarHtml, questionHtml, pct, esc, fmt } from "./render.js";

const ACTIVITY_DAYS = 28;
const HISTORY_PAGE = 30;
const ICE = "\u2744\uFE0E";
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const validGoal = (g) => Number.isInteger(g) && g >= 1 && g <= 1000;
const dayStart = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const dateText = (t, opts) => new Date(t).toLocaleDateString("en-SG", opts || { day: "numeric", month: "short", year: "numeric" });
const timeText = (t) => new Date(t).toLocaleTimeString("en-SG", { hour: "numeric", minute: "2-digit" });

// ctx: {store, paint, go, base()} where base() gives {index, themes, qInfo, sourceName, topicName}
export function createAdmin(ctx) {
  let data = null;        // {students, attempts, queue} as read from the database
  let goals = {};         // app_config daily_goal: {default, students: {id: goal}}
  let byStudent = new Map();
  let shown = HISTORY_PAGE;
  let wrongOnly = false;  // Recent answers: only wrong and partly right ones
  let current = null;     // the student whose page is open, so that paging and the filter reset for the next one

  const defaultGoal = () => (validGoal(goals.default) ? goals.default : L.DAILY_GOAL);
  const goalFor = (id) => { const g = goals.students && goals.students[id]; return validGoal(g) ? g : defaultGoal(); };
  const ownGoal = (id) => { const g = goals.students && goals.students[id]; return validGoal(g) ? g : null; };

  async function load() {
    const [d, g] = await Promise.all([ctx.store.adminData(), ctx.store.goals()]);
    data = d;
    goals = g && typeof g === "object" ? g : {};
    byStudent = new Map(data.students.map((s) => [s.id, { attempts: [], queue: [] }]));
    data.attempts.forEach((a) => { const b = byStudent.get(a.student_id); if (b) b.attempts.push(a); });
    data.queue.forEach((r) => { const b = byStudent.get(r.student_id); if (b) b.queue.push(r); });
  }

  // ---- the list of students -------------------------------------------------------------------
  async function showList() {
    ctx.paint(`<h1>Students</h1><p class="sub">Loading…</p>`);
    await load();
    const now = Date.now(), today = dayStart(now);
    const rows = data.students.map((s) => {
      const b = byStudent.get(s.id), sk = L.streak(b.attempts, now, goalFor(s.id));
      const last = b.attempts.length ? Date.parse(b.attempts[b.attempts.length - 1].answered_at) : null;
      const lastText = !last ? "Never" : dayStart(last) === today ? `Today, ${timeText(last)}` : dateText(last);
      return `<li><a class="srow" href="#student/${encodeURIComponent(s.id)}" aria-label="${esc(s.name)}">
        <span class="s-name">${esc(s.name)}<small>${esc(s.level || "No level")}</small></span>
        <span class="s-cell"><small>Today</small><b class="${sk.doneToday ? "ok" : ""}">${Math.min(sk.today, 9999)} / ${sk.goal}</b></span>
        <span class="s-cell"><small>Streak</small><b>${sk.days} ${sk.days === 1 ? "day" : "days"}</b></span>
        <span class="s-cell"><small>Answers</small><b>${b.attempts.length}</b></span>
        <span class="s-cell wide"><small>Last active</small><b>${esc(lastText)}</b></span>
      </a></li>`;
    }).join("");
    ctx.paint(`<h1>Students</h1>
      <p class="sub">${data.students.length ? plural(data.students.length, "student") : "No students yet"}. New accounts are made with <code>tools/students.py add</code> on your computer and show up here by themselves.</p>
      <section class="card">
        <h2>Daily goal for everyone</h2>
        <form data-form="admin-default" class="goal-form">
          <label>Answers a day that count for the streak<input name="goal" type="number" inputmode="numeric" min="1" max="1000" step="1" required value="${defaultGoal()}"></label>
          <button class="btn primary" type="submit">Save</button>
        </form>
        <p class="sub" role="status" data-goal-note>Students without their own number use this. You can give a student their own number on their page.</p>
      </section>
      <section class="card">
        <h2>All students</h2>
        ${data.students.length ? `<ul class="slist">${rows}</ul>` : '<p class="sub">When you add a student, they appear here.</p>'}
      </section>`);
  }

  // ---- one student ----------------------------------------------------------------------------
  async function showStudent(id, keepScroll) {
    if (!data || !byStudent.has(id)) await load();
    const s = data.students.find((x) => x.id === id);
    if (!s) return ctx.go("#students");
    if (current !== id) { current = id; shown = HISTORY_PAGE; wrongOnly = false; }
    const { index, themes, qInfo, sourceName, topicName } = ctx.base();
    const byId = new Map(index.map((r) => [r.id, r]));
    const b = byStudent.get(id), at = b.attempts, now = Date.now();
    const goal = goalFor(id), own = ownGoal(id);
    const sk = L.streak(at, now, goal);

    // summary
    const tried = new Set(at.map((a) => a.question_id)).size;
    const got = at.reduce((t, a) => t + (Number(a.marks_awarded) || 0), 0);
    const out = at.reduce((t, a) => t + (byId.get(a.question_id) ? Number(byId.get(a.question_id).marks) || 0 : 0), 0);
    const right = at.filter((a) => a.result === "correct").length;
    const due = b.queue.filter((r) => r.status === "due").length, mastered = b.queue.filter((r) => r.status === "mastered").length;
    const first = at.length ? Date.parse(at[0].answered_at) : null, last = at.length ? Date.parse(at[at.length - 1].answered_at) : null;

    // streak
    const mark = { done: "✓", frozen: ICE, missed: "×", open: "", none: "" };
    const word = { done: "goal met", frozen: "saved by a freeze", missed: "missed", open: "not met yet", none: "before the streak" };
    const td = new Date();
    const week = sk.week.map((w) => {
      const name = new Date(td.getFullYear(), td.getMonth(), td.getDate() - w.back).toLocaleDateString("en-SG", { weekday: "short" });
      return `<li class="${w.state}${w.back ? "" : " today"}" title="${name}: ${word[w.state]}"><span class="wd">${name.slice(0, 2)}</span><span class="wm" aria-hidden="true">${mark[w.state]}</span><span class="vh">${word[w.state]}</span></li>`;
    }).join("");

    // pentagon
    const stats = L.themeStats(at, qInfo, themes);

    // answers per day
    const counts = new Map();
    at.forEach((a) => { const d = dayStart(Date.parse(a.answered_at)); counts.set(d, (counts.get(d) || 0) + 1); });
    const days = [];
    for (let back = ACTIVITY_DAYS - 1; back >= 0; back -= 1) {
      const d = new Date(td.getFullYear(), td.getMonth(), td.getDate() - back).getTime();
      days.push({ d, n: counts.get(d) || 0, today: back === 0 });
    }
    const met = days.filter((x) => !x.today && x.n >= goal).length, active = days.filter((x) => x.n > 0).length;
    const total = days.reduce((t, x) => t + x.n, 0);

    // marks by topic: the latest answer to each question, as on the pentagon
    const latest = new Map();
    at.forEach((a) => latest.set(a.question_id, a));          // attempts come oldest first
    const topicsAgg = new Map();
    latest.forEach((a, qid) => {
      const q = byId.get(qid);
      if (!q || !(Number(q.marks) > 0)) return;
      const t = topicsAgg.get(q.primary_topic_id) || { id: q.primary_topic_id, n: 0, got: 0, out: 0 };
      t.n += 1; t.got += Number(a.marks_awarded) || 0; t.out += Number(q.marks);
      topicsAgg.set(q.primary_topic_id, t);
    });
    // topics with only a few questions answered go to the bottom, so one question cannot top the list
    const FEW = 5;
    const topicRows = [...topicsAgg.values()].map((t) => ({ ...t, p: t.got / t.out }))
      .sort((x, y) => (x.n < FEW) - (y.n < FEW) || x.p - y.p || y.n - x.n);

    // review list: questions waiting to come back, soonest first
    const waiting = b.queue.filter((r) => r.status === "due").sort((x, y) => (x.due_at < y.due_at ? -1 : 1));
    const checks = (ctx.base().intervals || [1, 3, 7]).length;
    const qLink = (qid) => `#sq/${encodeURIComponent(id)}/${encodeURIComponent(qid)}`;
    const qText = (q, qid) => (q ? `${esc(sourceName(q.source_id))} · Q${esc(q.q_number ?? "?")}` : `Question ${esc(qid)} (no longer in the bank)`);
    const todayStart = dayStart(now);
    const dueText = (r) => { const t = Date.parse(r.due_at); return t <= now ? '<span class="due-now">Due now</span>' : dayStart(t) === todayStart + 86400000 ? "Tomorrow" : dateText(t, { weekday: "short", day: "numeric", month: "short" }); };

    // recent answers
    const pool = wrongOnly ? at.filter((a) => a.result !== "correct") : at;
    const recent = pool.slice(-shown).reverse();
    const label = { correct: "Correct", partial: "Partly", wrong: "Wrong" };
    const modeName = { practice: "Practice", review: "Review", test: "Test" };

    ctx.paint(`<p><a class="back" href="#students">← All students</a></p>
      <h1>${esc(s.name)} <span class="h-sub">${esc(s.level || "No level")}</span></h1>

      <section class="card">
        <h2>Summary</h2>
        <dl class="stats">
          <div><dt>Questions tried</dt><dd>${tried}</dd></div>
          <div><dt>Answers given</dt><dd>${at.length}</dd></div>
          <div><dt>Marks</dt><dd>${out ? pct(Math.min(1, got / out)) + "%" : "–"}</dd></div>
          <div><dt>Fully correct</dt><dd>${right}</dd></div>
          <div><dt>On review list</dt><dd>${due}</dd></div>
          <div><dt>Mastered</dt><dd>${mastered}</dd></div>
        </dl>
        <p class="sub">${first ? `First answer on ${dateText(first)}. Last answer on ${dateText(last)} at ${timeText(last)}.` : "No answers yet."}
          Marks are ${fmt(got)} out of ${fmt(out)} over every answer given.</p>
      </section>

      <section class="card">
        <h2>Daily goal and streak</h2>
        <form data-form="admin-goal" data-id="${esc(id)}" class="goal-form">
          <label>Answers a day for ${esc(s.name)}<input name="goal" type="number" inputmode="numeric" min="1" max="1000" step="1" value="${own ?? ""}" placeholder="${defaultGoal()} (everyone's goal)"></label>
          <button class="btn primary" type="submit">Save</button>
          ${own != null ? `<button class="btn" type="button" data-act="admin-goal-clear" data-id="${esc(id)}">Use everyone's goal</button>` : ""}
        </form>
        <p class="sub" role="status" data-goal-note>${own != null ? `${esc(s.name)} has their own goal of ${own}. Everyone's goal is ${defaultGoal()}.` : `${esc(s.name)} uses everyone's goal of ${defaultGoal()}. Type a number to give them their own.`}</p>
        <div class="streak admin-streak">
          <p class="streak-n${sk.days ? "" : " none"}"><span class="flame" aria-hidden="true">🔥</span><b>${sk.days}</b><span>day streak</span></p>
          <div class="today"><progress max="${sk.goal}" value="${Math.min(sk.today, sk.goal)}"></progress><span>${sk.today} of ${sk.goal} today</span></div>
          <ol class="week" aria-label="The last 7 days">${week}</ol>
          <p class="freezes">${Array.from({ length: L.FREEZE_MAX }, (_, i) => `<span class="ice${i < sk.freezes ? " on" : ""}" aria-hidden="true">${ICE}</span>`).join("")}<span>${sk.freezes} of ${L.FREEZE_MAX} freezes</span></p>
        </div>
        <p class="sub">The streak is worked out again from the answers with the goal as it is now, so changing the goal also changes past days.</p>
      </section>

      ${themes.length ? `<section class="card">
        <h2>Pentagon</h2>
        <div class="radar-box">${radarHtml(stats, { calm: true })}</div>
        <div class="themes">${stats.map((t) => `<div class="theme-btn static"><span class="t-name">${esc(t.theme)}</span><b>${pct(t.value)}%</b><small>${pct(t.accuracy)}% of marks on ${t.tried} of ${L.STAT_WINDOW} questions</small></div>`).join("")}</div>
      </section>` : ""}

      <section class="card">
        <h2>Answers per day</h2>
        ${activityChart(days, goal)}
        <p class="sub">Last ${ACTIVITY_DAYS} days: ${plural(total, "answer")} on ${plural(active, "day")}. Goal of ${goal} met on ${met} of the ${ACTIVITY_DAYS - 1} days before today.</p>
      </section>

      <section class="card">
        <h2>Marks by topic</h2>
        ${topicRows.length ? `<p class="sub">Weakest first. Each question counts once, with its latest answer. Topics with fewer than ${FEW} questions answered are at the bottom.</p>
        <div class="table-scroll"><table class="topic-table"><thead><tr><th>Topic</th><th class="num">Questions</th><th class="num">Marks</th></tr></thead><tbody>
          ${topicRows.map((t) => `<tr${t.n < FEW ? ' class="few"' : ""}><td>${esc(topicName(t.id))}</td><td class="num">${t.n}</td><td class="num"><span class="tbar"><i class="${t.p >= 0.75 ? "ok" : t.p >= 0.5 ? "mid" : "low"}" style="width:${pct(t.p)}%"></i></span>${pct(t.p)}%</td></tr>`).join("")}
        </tbody></table></div>` : '<p class="sub">No answers yet.</p>'}
      </section>

      <section class="card" id="review-list">
        <h2>Review list</h2>
        ${waiting.length ? `<p class="sub">${plural(waiting.length, "question")} waiting to come back to ${esc(s.name)}, soonest first. Tap one to see it with ${esc(s.name)}'s answer.</p>
        <ul class="results">${waiting.slice(0, 200).map((r) => {
          const q = byId.get(r.question_id);
          return `<li class="linked"><a class="rlink" href="${qLink(r.question_id)}"><span class="badge partial" title="Each question comes back for ${checks} checks before it is mastered">Check ${Math.min((Number(r.interval_step) || 0) + 1, checks)} of ${checks}</span>
            <span>${qText(q, r.question_id)}<small class="r-meta">${q ? esc(topicName(q.primary_topic_id)) : ""}</small></span>
            <span class="marks">${dueText(r)}</span></a></li>`;
        }).join("")}</ul>
        ${waiting.length > 200 ? `<p class="sub">The first 200 are shown.</p>` : ""}` : `<p class="sub">Nothing on ${esc(s.name)}'s review list.</p>`}
      </section>

      <section class="card" id="recent">
        <h2>Recent answers</h2>
        <div class="seg-filter" role="group" aria-label="Which answers"><button type="button" data-act="admin-filter" data-id="${esc(id)}" data-wrong="0" aria-pressed="${!wrongOnly}">All</button><button type="button" data-act="admin-filter" data-id="${esc(id)}" data-wrong="1" aria-pressed="${wrongOnly}">Wrong and partly right</button></div>
        ${recent.length ? `<ul class="results">${recent.map((a) => {
          const q = byId.get(a.question_id), t = Date.parse(a.answered_at);
          const body = `<span class="badge ${a.result}">${label[a.result] || esc(a.result)}</span>
            <span>${qText(q, a.question_id)}<small class="r-meta">${dateText(t, { day: "numeric", month: "short" })} ${timeText(t)} · ${modeName[a.mode] || esc(a.mode)}${q ? ` · ${esc(topicName(q.primary_topic_id))}` : ""}</small></span>
            <span class="marks">${fmt(Number(a.marks_awarded) || 0)} / ${q ? fmt(q.marks) : "?"}</span>`;
          return q ? `<li class="linked"><a class="rlink" href="${qLink(a.question_id)}">${body}</a></li>` : `<li>${body}</li>`;
        }).join("")}</ul>
        ${pool.length > shown ? `<div class="row"><button type="button" class="btn" data-act="admin-more" data-id="${esc(id)}">Show ${Math.min(HISTORY_PAGE, pool.length - shown)} more</button><span class="sub">${shown} of ${pool.length} shown</span></div>` : ""}`
        : `<p class="sub">${wrongOnly ? "No wrong or partly right answers." : "No answers yet."}</p>`}
      </section>`, keepScroll);
  }

  // ---- one question, with a student's answer ----------------------------------------------------
  async function showQuestion(id, qid) {
    if (!data || !byStudent.has(id)) await load();
    const s = data.students.find((x) => x.id === id);
    if (!s) return ctx.go("#students");
    const back = `<p><a class="back" href="#student/${encodeURIComponent(id)}">← ${esc(s.name)}</a></p>`;
    ctx.paint(`${back}<p class="sub">Loading the question…</p>`);
    const { index, sourceName, topicName } = ctx.base();
    // the link carries the id as text; the database's ids are numbers, the trial bank's are text
    const known = index.find((r) => String(r.id) === qid);
    const [q] = known ? await ctx.store.questions([known.id]) : [];
    if (!q) return ctx.paint(`${back}<section class="card"><p>This question is no longer in the bank.</p></section>`);
    const same = (x) => String(x) === String(q.id);
    const mine = byStudent.get(id).attempts.filter((a) => same(a.question_id));
    const last = mine[mine.length - 1];
    const row = byStudent.get(id).queue.find((r) => same(r.question_id));
    const label = { correct: "Correct", partial: "Partly right", wrong: "Wrong" };
    const modeName = { practice: "practice", review: "review", test: "a test" };
    let line = `${esc(s.name)} has not answered this question.`;
    if (last) {
      const t = Date.parse(last.answered_at);
      line = `<span class="badge ${last.result}">${label[last.result] || esc(last.result)}</span> ${esc(s.name)}'s latest answer, on ${dateText(t, { weekday: "short", day: "numeric", month: "short" })} at ${timeText(t)} in ${modeName[last.mode] || esc(last.mode)}: ${fmt(Number(last.marks_awarded) || 0)} out of ${fmt(q.marks)}.`;
      if (q.section === "mcq" && last.selected_option == null) line += " Which option was picked was not recorded.";
      if (q.section !== "mcq" && !last.keywords_hit) line += ` ${esc(s.name)} marked it with Got it / Partly / Missed, so there are no key words to show.`;
      if (mine.length > 1) line += ` Answered ${plural(mine.length, "time")} in all.`;
    }
    const queueLine = !row ? "" : row.status === "mastered" ? `Mastered: it has left the review list.`
      : Date.parse(row.due_at) <= Date.now() ? `On the review list and due now.` : `On the review list; it comes back on ${dateText(Date.parse(row.due_at), { weekday: "long", day: "numeric", month: "short" })}.`;
    // the question as the student saw it after answering, without the answer boxes or marking buttons
    const st = {
      selected: last && last.selected_option != null ? Number(last.selected_option) : null,
      revealed: true, choices: [], typed: [], kwMode: [], saved: { view: true },
      view: { name: s.name, whose: `${s.name}'s`, hits: last ? last.keywords_hit : null },
    };
    ctx.paint(`${back}
      <section class="card answer-line"><p>${line}</p>${queueLine ? `<p class="sub">${queueLine}</p>` : ""}</section>
      ${questionHtml(q, st, { source: sourceName(q.source_id), topic: topicName(q.primary_topic_id) })}`);
  }

  // Bars of answers per day, with the goal as a dashed line. Days that met the goal are filled.
  function activityChart(days, goal) {
    const W = 560, H = 200, padL = 44, padR = 4, padB = 28, padT = 12, n = days.length;
    const max = Math.max(goal, ...days.map((x) => x.n), 1);
    const top = niceTop(max), plotH = H - padB - padT, slot = (W - padL - padR) / n, bw = Math.max(4, slot * 0.68);
    const y = (v) => padT + plotH - (v / top) * plotH;
    const ticks = [0, top / 2, top].map((v) => `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${padL - 6}" y="${y(v) + 5}" text-anchor="end">${Math.round(v)}</text>`).join("");
    const bars = days.map((x, i) => {
      const h = Math.max(x.n ? 2 : 0, (x.n / top) * plotH), bx = padL + i * slot + (slot - bw) / 2;
      const cls = x.n >= goal ? "met" : x.today ? "today" : "short";
      return `<rect class="${cls}" x="${bx.toFixed(1)}" y="${(padT + plotH - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2"><title>${dateText(x.d, { weekday: "short", day: "numeric", month: "short" })}: ${plural(x.n, "answer")}</title></rect>`;
    }).join("");
    const labels = days.map((x, i) => (i % 7 === 0 || x.today) ? `<text class="tick" x="${x.today ? W - padR : (padL + i * slot + slot / 2).toFixed(1)}" y="${H - 6}" text-anchor="${x.today ? "end" : "middle"}">${x.today ? "Today" : dateText(x.d, { day: "numeric", month: "short" })}</text>` : "").join("");
    return `<svg class="activity" viewBox="0 0 ${W} ${H}" role="img" aria-label="Answers per day for the last ${n} days; goal ${goal}">
      ${ticks}${bars}<line class="goal" x1="${padL}" x2="${W - padR}" y1="${y(goal)}" y2="${y(goal)}"/>${labels}</svg>
      <p class="legend"><span class="key met"></span>Goal met <span class="key short"></span>Below goal <span class="key goal"></span>Goal of ${goal}</p>`;
  }
  function niceTop(v) {
    const p = 10 ** Math.floor(Math.log10(v)), m = v / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }

  // ---- saving the goals ------------------------------------------------------------------------
  async function saveGoal(id, raw) {
    const fresh = await ctx.store.goals();            // read again so that two open tabs do not undo each other
    const next = { ...(fresh && typeof fresh === "object" ? fresh : {}) };
    next.students = { ...(next.students || {}) };
    if (raw === null) {
      if (id) delete next.students[id];
    } else {
      const g = Number(raw);
      if (!validGoal(g)) throw new Error("The goal is a whole number from 1 to 1000.");
      if (id) next.students[id] = g; else next.default = g;
    }
    await ctx.store.saveGoals(next);
    goals = next;
  }

  return {
    route(h, keepScroll) {
      const qm = /^#sq\/([^/]+)\/([^/]+)$/.exec(h);
      if (qm) return showQuestion(decodeURIComponent(qm[1]), decodeURIComponent(qm[2]));
      const m = /^#student\/(.+)$/.exec(h);
      if (m) return showStudent(decodeURIComponent(m[1]), keepScroll);
      return showList();
    },
    async submit(form, data, el) {
      if (form === "admin-default") {
        await saveGoal(null, data.goal);
        await showList();
        const note = document.querySelector("[data-goal-note]");
        if (note) note.textContent = `Saved. Everyone without their own number now needs ${defaultGoal()} answers a day.`;
      } else if (form === "admin-goal") {
        const id = el.dataset.id;
        await saveGoal(id, String(data.goal).trim() === "" ? null : data.goal);
        await showStudent(id, true);
        const note = document.querySelector("[data-goal-note]");
        if (note) note.textContent = `Saved. ${note.textContent}`;
      }
    },
    async click(act) {
      const a = act.dataset.act;
      if (a === "admin-more") { shown += HISTORY_PAGE; return showStudent(act.dataset.id, true); }
      if (a === "admin-filter") { wrongOnly = act.dataset.wrong === "1"; shown = HISTORY_PAGE; return showStudent(act.dataset.id, true); }
      if (a === "admin-goal-clear") {
        await saveGoal(act.dataset.id, null);
        await showStudent(act.dataset.id, true);
        const note = document.querySelector("[data-goal-note]");
        if (note) note.textContent = `Saved. ${note.textContent}`;
      }
    },
    reset() { data = null; goals = {}; byStudent = new Map(); shown = HISTORY_PAGE; wrongOnly = false; current = null; },
  };
}
