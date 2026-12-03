"use client";

import "../../ascent/styles/flight-log-additions.css";
import "../../ascent/styles/done-task-effects.css";
import { useCallback, useEffect, useRef, useState } from "react";

// ----- Scheduler hook (unchanged) -----

export function useScheduler(job_id: string) {
  useEffect(() => {
    const base_url = process.env.NEXT_PUBLIC_API_URL;
    fetch(`${base_url}/scheduler/start/${job_id}`, {
      method: "POST",
    }).catch((err) => console.error("Failed to start scheduler job:", err));

    return () => {
      navigator.sendBeacon(`${base_url}/scheduler/stop/${job_id}`);
    };
  }, [job_id]);
}

// ----- Types & date helpers -----

type Task = {
  id: number; // sheet row number
  do: boolean;
  done: boolean;
  name: string; // stand in for "task"
  assigned_by: string;
  due_by: string; // YYYY-MM-DD
  est_time_rem: string;
  days_rem: string;
  completed_on: string | null;
  scheduledFor: string | null; // YYYY-MM-DD, set in custom mode
};

type Mode = "due" | "custom";

const API = process.env.NEXT_PUBLIC_API_URL;
const POOL = "pool";

const toKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const parseKey = (k: string) => {
  const [y, m, d] = k.split("-").map(Number);
  return new Date(y, m - 1, d);
};

function nextSevenDays(): Date[] {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });
}

function dayLabel(d: Date, i: number) {
  const short = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (i === 0) return `Today, ${short}`;
  if (i === 1) return `Tomorrow, ${short}`;
  return `${d.toLocaleDateString("en-US", { weekday: "long" })}, ${short}`;
}

/**
 * `urgency` drives the color coding (see the data-due rules in the CSS):
 *   "overdue" and "0" = red, "1" = orange, "2" = yellow, "3" = green,
 *   "4" = blue, "5" = indigo, "6" (6+ days out) = violet, "done" = no tint.
 */
function statusFor(task: Task, todayKey: string) {
  if (task.done) return { status: "done", label: "Done", urgency: "done" };
  const diff = Math.round(
    (parseKey(task.due_by).getTime() - parseKey(todayKey).getTime()) / 86_400_000
  );
  if (diff < 0) return { status: "overdue", label: "Overdue", urgency: "overdue" };
  if (diff === 0) return { status: "today", label: "Due today", urgency: "0" };
  return { status: "upcoming", label: `Due in ${diff}d`, urgency: String(Math.min(diff, 6)) };
}

/**
 * Parses est_time_rem into hours. Handles free-text values like "2 hours",
 * "90 minutes", "3 days", "1+ days", "2.5h", or a bare number (assumed
 * hours). "+" is treated as an open-ended minimum — "1+ days" becomes 24h,
 * same as a flat "1 day" — since that's the safest lower-bound estimate
 * for coloring. Returns null for empty/unparseable values, which hides
 * the pill.
 */
function parseHours(v: string | null | undefined): number | null {
  if (!v || !v.trim()) return null;
  const s = v.toLowerCase();
  const numMatch = s.match(/[\d.]+/);
  if (!numMatch) return null;
  const num = parseFloat(numMatch[0]);
  if (!Number.isFinite(num)) return null;

  if (s.includes("day")) return num * 24;
  if (s.includes("h")) return num; // "hour"/"hours"/"h" all contain "h"
  if (s.includes("min") || /\dm\b/.test(s)) return num / 60;
  return num; // bare number, assume hours
}

/**
 * Buckets hours into the same color scale as the due-date pill, but in
 * the opposite direction: quick tasks are green, long ones are red.
 */
function estUrgency(hours: number): string {
  if (hours < 1) return "3"; // green
  if (hours < 4) return "2"; // yellow
  if (hours < 24) return "1"; // orange
  return "0"; // red — a day or more
}

function formatHours(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)}m`;
  if (hours >= 24 && hours % 24 === 0) return `${hours / 24}d`;
  return hours % 1 === 0 ? `${hours}h` : `${hours.toFixed(1)}h`;
}

const sortTasks = (ts: Task[]) =>
  [...ts].sort((a, b) => a.due_by.localeCompare(b.due_by) || a.name.localeCompare(b.name));

// ----- Points data -----

type PointTask = {
  id: number;
  name: string;
  points: number; // calculated on the backend from due date vs completion date
  completed_on: string; // YYYY-MM-DD
  due_by: string; // YYYY-MM-DD
};
type PointDay = { date: string; points: number; tasks: PointTask[] };
type WeekPoints = { weekly: number; days: PointDay[] }; // days: Mon -> Sun

const POINT_DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function mondayKey() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return toKey(d);
}

/** [name, points, days early] per weekday, Mon -> Sun. FILLER until the endpoint exists. */
const FILLER: [string, number, number][][] = [
  [["Send invoice to Dana", 16, 2], ["Update project tracker", 10, 0]],
  [["Pay electricity bill", 13, 1], ["Schedule team 1:1s", 10, 0], ["Outline blog post", 13, 1]],
  [["Submit expense report", 16, 2]],
  [["Renew gym membership", 10, 0], ["Book flights", 13, 1]],
  [["Reply to housing inquiry", 10, 0], ["Book dentist appointment", 13, 1]],
  [["Laundry and meal prep", 10, 0]],
  [],
];

/** FILLER: stands in for GET /sheets/to-do/points/:weekStart. Days after today have no tasks. */
function fillerWeek(weekStart: string, todayKey: string): WeekPoints {
  const days = FILLER.map((list, i) => {
    const d = parseKey(weekStart);
    d.setDate(d.getDate() + i);
    const date = toKey(d);
    const tasks: PointTask[] =
      date > todayKey
        ? []
        : list.map(([name, points, early], j) => {
            const due = parseKey(date);
            due.setDate(due.getDate() + early);
            return { id: i * 10 + j, name, points, completed_on: date, due_by: toKey(due) };
          });
    return { date, points: tasks.reduce((s, t) => s + t.points, 0), tasks };
  });
  return { weekly: days.reduce((s, d) => s + d.points, 0), days };
}

function timingLabel(t: PointTask) {
  const diff = Math.round((parseKey(t.due_by).getTime() - parseKey(t.completed_on).getTime()) / 86_400_000);
  if (diff > 0) return `${diff}d early`;
  if (diff === 0) return "On time";
  return `${-diff}d late`;
}

function useWeekPoints() {
  const [points, setPoints] = useState<WeekPoints | null>(null);
  useEffect(() => {
    const weekStart = mondayKey();
    const load = async () => {
      try {
        const res = await fetch(`${API}/sheets/to-do/points/${weekStart}`);
        if (!res.ok) throw new Error(String(res.status));
        setPoints(await res.json());
      } catch {
        // No endpoint yet: fall back to filler (remove this once the backend returns real data).
        setPoints((p) => p ?? fillerWeek(weekStart, toKey(new Date())));
      }
    };
    load();
    const t = setInterval(load, 10_000); // same cadence as the task list
    return () => clearInterval(t);
  }, []);
  return points;
}

/** Counts up to `target`; skipped for reduced-motion users. */
function useCountUp(target: number, ms = 700) {
  const [value, setValue] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = target;
      setValue(target);
      return;
    }
    const start = performance.now();
    const begin = from.current;
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      from.current = begin + (target - begin) * (1 - Math.pow(1 - p, 3));
      setValue(from.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return Math.round(value);
}

// ----- Data hook -----

function useTasks() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState<string | null>(null);
  const tasksRef = useRef<Task[]>([]);
  tasksRef.current = tasks;
  const dragging = useRef(false); // skip polling while a drag is in progress

  const load = useCallback(async () => {
    if (dragging.current) return;
    try {
      const res = await fetch(`${API}/sheets/to-do/tasks`);
      if (!res.ok) throw new Error(String(res.status));
      setTasks(await res.json());
      setError(null);
    } catch {
      setError("Couldn't load tasks. Retrying shortly.");
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 10_000); // matches the backend sync interval
    return () => clearInterval(t);
  }, [load]);

  const schedule = useCallback(async (id: number, date: string | null) => {
    const previous = tasksRef.current.find((t) => t.id === id)?.scheduledFor ?? null;
    setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, scheduledFor: date } : t)));
    try {
      const res = await fetch(`${API}/sheets/to-do/tasks/${id}/schedule`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduled_for: date }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, scheduledFor: previous } : t)));
      setError("Couldn't save that change. It was undone.");
    }
  }, []);

  return { tasks, error, schedule, dragging };
}

// ----- Row -----

function TaskRow(props: {
  task: Task;
  todayKey: string;
  draggable: boolean;
  isDragging: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  moveControl?: React.ReactNode;
}) {
  const { task, todayKey, draggable, isDragging, onDragStart, onDragEnd, moveControl } = props;
  const { status, label, urgency } = statusFor(task, todayKey);
  const hours = parseHours(task.est_time_rem);

  return (
    <div
      className={`asc-log-task${draggable ? " fl-draggable" : ""}${isDragging ? " fl-dragging" : ""}`}
      data-due={urgency}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onPointerMove={
        task.done
          ? (e) => {
              const r = e.currentTarget.getBoundingClientRect();
              e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
              e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
            }
          : undefined
      }
    >
      {/* Absolutely positioned in the row's left padding, so it never shifts the checkbox */}
      {task.do && !task.done && (
        <span className="fl-do" role="img" aria-label="Marked to do" title="Marked to do">
          !
        </span>
      )}
      <div className="asc-log-task-left">
        <div className={`asc-task-check${task.done ? " done" : ""}`} />
        <div className="asc-task-name">
          {task.name}
          <span className="asc-task-cat">{task.assigned_by}</span>
        </div>
      </div>
      <div className="fl-task-right">
        {moveControl}
        {hours !== null && !task.done && (
          <div className="asc-pill" data-est={estUrgency(hours)} title={task.est_time_rem}>
            {formatHours(hours)}
          </div>
        )}
        <div className={`asc-pill ${status}`} data-due={urgency}>
          {label}
        </div>
      </div>
    </div>
  );
}

// ----- Points column -----

function Chevron() {
  return (
    <svg className="fl-chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

function PointsColumn(props: {
  points: WeekPoints | null;
  todayKey: string;
  open: boolean;
  openDay: string | null;
  onToggleDay: (date: string) => void;
}) {
  const { points, todayKey, open, openDay, onToggleDay } = props;
  return (
    <aside className="fl-side" id="fl-points-panel" aria-hidden={!open} aria-label="Points by day">
      <div className="fl-side-inner">
        <p className="asc-eyebrow">This week</p>
        {(points?.days ?? []).map((d, i) => {
          const future = d.date > todayKey;
          const expanded = openDay === d.date;
          return (
            <div key={d.date}>
              <button
                type="button"
                className={`fl-pday${expanded ? " on" : ""}${d.date === todayKey ? " today" : ""}`}
                aria-expanded={expanded}
                disabled={future}
                onClick={() => onToggleDay(d.date)}
              >
                <span className="fl-pday-name">
                  {POINT_DAY_NAMES[i]}
                  <small>{parseKey(d.date).getDate()}</small>
                </span>
                <span className="fl-pday-pts">{future ? "–" : `${d.points} pts`}</span>
                <Chevron />
              </button>
              <div className={`fl-expand${expanded ? " open" : ""}`}>
                <div>
                  {d.tasks.length === 0 ? (
                    <p className="fl-pday-empty">No tasks completed.</p>
                  ) : (
                    d.tasks.map((t) => (
                      <div className="fl-ptask" key={t.id}>
                        <div className="fl-ptask-main">
                          <span className="fl-ptask-name">{t.name}</span>
                          <span className="fl-ptask-meta">
                            Completed{" "}
                            {parseKey(t.completed_on).toLocaleDateString("en-US", {
                              weekday: "short",
                              month: "short",
                              day: "numeric",
                            })}{" "}
                            · {timingLabel(t)}
                          </span>
                        </div>
                        <span className="fl-chip">+{t.points}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

// ----- View -----

export default function FlightLogView() {
  useScheduler("update_todo_list");

  const { tasks, error, schedule, dragging } = useTasks();
  const points = useWeekPoints();
  const [mode, setMode] = useState<Mode>("due");
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [pointsOpen, setPointsOpen] = useState(false);
  const [openDay, setOpenDay] = useState<string | null>(null);
  const weeklyShown = useCountUp(points?.weekly ?? 0);

  // Fallback for drags that end outside any drop zone (e.g. dropped on the
  // page background, or cancelled with Esc) — "dragend" always fires on
  // window even when the row itself has already unmounted.
  useEffect(() => {
    const clear = () => {
      setDraggingId(null);
      dragging.current = false;
    };
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, [dragging]);

  const days = nextSevenDays();
  const dayKeys = days.map(toKey);
  const todayKey = dayKeys[0];

  const dueOn = (key: string) => sortTasks(tasks.filter((t) => t.due_by === key));
  const plannedOn = (key: string) => sortTasks(tasks.filter((t) => t.scheduledFor === key));
  const pool = sortTasks(
    tasks.filter((t) => !t.done && !(t.scheduledFor && dayKeys.includes(t.scheduledFor)))
  );

  function handleDrop(e: React.DragEvent, key: string) {
    e.preventDefault();
    setOverKey(null);
    setDraggingId(null); // the row may re-render into a different list before its own
    dragging.current = false; // dragend event would fire, so clear the state here too
    const id = Number(e.dataTransfer.getData("text/plain"));
    const task = tasks.find((t) => t.id === id);
    const target = key === POOL ? null : key;
    if (task && task.scheduledFor !== target) schedule(id, target);
  }

  const zoneProps = (key: string) => ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setOverKey(key);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverKey(null);
    },
    onDrop: (e: React.DragEvent) => handleDrop(e, key),
  });

  const renderTask = (t: Task, draggable: boolean) => (
    <TaskRow
      key={t.id}
      task={t}
      todayKey={todayKey}
      draggable={draggable}
      isDragging={draggingId === t.id}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", String(t.id));
        e.dataTransfer.effectAllowed = "move";
        dragging.current = true;
        setDraggingId(t.id);
      }}
      onDragEnd={() => {
        dragging.current = false;
        setDraggingId(null);
        setOverKey(null);
      }}
      // Select is the keyboard and touch fallback for drag and drop
      moveControl={
        draggable ? (
          <select
            className="fl-move"
            aria-label={`Schedule ${t.name}`}
            value={t.scheduledFor && dayKeys.includes(t.scheduledFor) ? t.scheduledFor : ""}
            onChange={(e) => schedule(t.id, e.target.value || null)}
          >
            <option value="">Unscheduled</option>
            {days.map((d, i) => (
              <option key={dayKeys[i]} value={dayKeys[i]}>
                {dayLabel(d, i)}
              </option>
            ))}
          </select>
        ) : null
      }
    />
  );

  const renderDays = (getTasks: (key: string) => Task[], custom: boolean) =>
    days.map((d, i) => {
      const key = dayKeys[i];
      const list = getTasks(key);
      const isLast = i === days.length - 1;
      return (
        <div
          className={`asc-log-day${custom && overKey === key ? " fl-over" : ""}`}
          key={key}
          style={isLast ? { borderLeftColor: "transparent", marginBottom: 0 } : undefined}
          {...(custom ? zoneProps(key) : {})}
        >
          <div className="asc-log-day-label">{dayLabel(d, i)}</div>
          {list.map((t) => renderTask(t, custom))}
          {list.length === 0 && (
            <div className="fl-empty">{custom ? "Drop a task here" : "Nothing due"}</div>
          )}
        </div>
      );
    });

  return (
    <div className="asc-view">
      <div className={`fl-layout${pointsOpen ? " open" : ""}`}>
        <div className="fl-main">
          <div className="asc-section-head fl-head">
            {/* Weekly points: click to slide in the day-by-day column */}
            <button
              type="button"
              className={`fl-score${pointsOpen ? " open" : ""}`}
              aria-expanded={pointsOpen}
              aria-controls="fl-points-panel"
              onClick={() => {
                setPointsOpen((o) => !o);
                setOpenDay(null);
              }}
            >
              <span className="fl-score-num">{weeklyShown}</span>
              <span className="fl-score-label">points this week</span>
              <span className="fl-score-hint">
                {pointsOpen ? "Hide days" : "See by day"}
                <Chevron />
              </span>
            </button>
            <div className="fl-toggle" role="tablist" aria-label="View mode">
              <button
                className="fl-toggle-due"
                role="tab"
                aria-selected={mode === "due"}
                onClick={() => setMode("due")}
              >
                By due date
              </button>
              <button
                className="fl-toggle-custom"
                role="tab"
                aria-selected={mode === "custom"}
                onClick={() => setMode("custom")}
              >
                Custom
              </button>
            </div>
          </div>

          {error && (
            <p className="fl-error" role="alert">
              {error}
            </p>
          )}

          {mode === "custom" && (
            <>
              <div className="asc-section-head">
                <h2>Unscheduled</h2>
                <span className="asc-section-note">{pool.length} to place</span>
              </div>
              <div
                className={`asc-card fl-pool${overKey === POOL ? " fl-over" : ""}`}
                {...zoneProps(POOL)}
              >
                {pool.map((t) => renderTask(t, true))}
                {pool.length === 0 && <div className="fl-empty">Everything is scheduled.</div>}
              </div>
              <div className="asc-section-head">
                <h2>Next 7 days</h2>
              </div>
            </>
          )}

          <div className="asc-card">
            {mode === "due" ? renderDays(dueOn, false) : renderDays(plannedOn, true)}
          </div>

          <p style={{ fontSize: 12, color: "var(--text-dimmer)", marginTop: 14 }}>
            {mode === "due"
              ? "Tasks are logged and checked off in your sheet — this view just keeps score. To add or edit a task, open growth-log.xlsx."
              : "Drag tasks onto a day, or use the menu on each task. Your plan is saved here, not in the sheet."}
          </p>
        </div>

        <PointsColumn
          points={points}
          todayKey={todayKey}
          open={pointsOpen}
          openDay={openDay}
          onToggleDay={(date) => setOpenDay((cur) => (cur === date ? null : date))}
        />
      </div>
    </div>
  );
}