/* THE NAMA PAGE — the handbook opens as you read.

   The ink plate beside the story holds the firm's handbook, Where the Week
   Goes, built in CSS as a real box of planes (see nama.css). This file turns
   the reader's place among the six steps of text into one number, and that
   number into the book's pose: shut and standing, lying open, one leaf
   turned per step, then shut again and facing the reader as the launch.

   It writes custom properties and nothing else. All geometry, and every
   resting value, lives in the stylesheet.

   FAIL VISIBLE, as everywhere on this page. Nothing is hidden up front: with
   no script the book rests closed, showing its cover, and every step of text
   is complete beside it. */
(function () {
  "use strict";

  const reducedMotion =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const mix = (a, b, f) => a + (b - a) * f;
  const smoother = (x) => x * x * x * (x * (x * 6 - 15) + 10);

  /* ============================================================
     THE SCRIPT OF THE PICTURE
     ============================================================
     How the whole book sits at each step of text, in page order. This table
     is the direction of the scene: change a number and the book holds itself
     differently at that step, with no other code to touch.

       rx    tipped back toward the reader, degrees (0 upright, 90 flat)
       ry    turned on its spine axis, degrees (negative shows the spine)
       grow  scale                                                         */
  const STEP = { hero: 0, problem: 1, audit: 2, build: 3, run: 4, launch: 5 };
  const POSES = [
    { rx: 6, ry: -30, grow: 1 },       // hero: shut, standing, spine toward us
    { rx: 30, ry: 0, grow: 1 },        // the problem: laid open
    { rx: 34, ry: 4, grow: 1.04 },     // 01 audit
    { rx: 30, ry: -4, grow: 1.04 },    // 02 build
    { rx: 34, ry: 3, grow: 1.04 },     // 03 run
    { rx: 4, ry: -16, grow: 1.12 },    // the launch: shut, facing the reader
  ];
  const POSE_KEYS = Object.keys(POSES[0]);
  const LAST_STEP = POSES.length - 1;

  /* The leaves, front board first. Leaf k turns as the reader goes from step
     k to step k + 1, and all of them come back as the book shuts for the
     launch: the last leaf first, the front board last. */
  const LEAF_COUNT = 4;
  const CLOSE_SPAN = 0.62;           // share of the last gap each leaf takes to come back
  const LEAF_GAP = 1.4;              // px between leaves in a stack

  const DWELL = 0.2;                 // share of each gap in which the book holds still
  const FOLLOW = 6;                  // how quickly the picture catches the scroll; higher is tighter
  const SETTLED = 0.0004;            // below this change, a frame writes nothing
  const TILT_DEGREES = 5;            // how far the pointer can tip the book, each way
  const TILT_FOLLOW = 4;

  /* The tally on the "count one week" page: jobs and how many marks each
     gets. Made-up numbers for the picture, not client figures. */
  const TALLY_ROWS = [
    { job: "Email", marks: 14 },
    { job: "Quotes", marks: 8 },
    { job: "Data entry", marks: 11 },
    { job: "Chasing", marks: 6 },
  ];
  const TALLY_DRAW = { from: STEP.problem + 0.5, to: STEP.audit - 0.03 };   // done as the page comes to rest
  const TICKS_DRAW = { from: STEP.build + 0.62, to: STEP.run - 0.03 };
  const MARK = { step: 9, height: 24, group: 5, groupGap: 9 };
  const SVG_NS = "http://www.w3.org/2000/svg";

  /* ---------- scroll to pose (pure) ---------- */

  /** Where `focus` falls among the steps' centres, as a number 0..last. */
  function stepProgress(centres, focus) {
    const last = centres.length - 1;
    if (last < 1 || focus <= centres[0]) return 0;
    for (let i = 0; i < last; i++) {
      const a = centres[i];
      const b = centres[i + 1];
      if (focus < b) return i + (b > a ? (focus - a) / (b - a) : 0);
    }
    return last;
  }

  /** Holds each whole step for a while, then eases to the next. */
  function dwell(progress) {
    const whole = Math.floor(progress);
    const part = clamp((progress - whole - DWELL) / (1 - 2 * DWELL), 0, 1);
    return whole + smoother(part);
  }

  /** How the book sits at a step number, blended between its two neighbours. */
  function poseAt(step) {
    const s = clamp(step, 0, LAST_STEP);
    const i = Math.min(Math.floor(s), LAST_STEP - 1);
    const f = s - i;
    return POSE_KEYS.reduce((pose, key) => ({ ...pose, [key]: mix(POSES[i][key], POSES[i + 1][key], f) }), {});
  }

  /** 0 while leaf `index` lies on the right-hand stack, 1 once turned to the left. */
  function leafTurn(index, step) {
    const opened = clamp(step - index, 0, 1);
    const closing = clamp(step - STEP.run, 0, 1);
    const order = LEAF_COUNT - 1 - index;                  // the last leaf comes back first
    const delay = (order / (LEAF_COUNT - 1)) * (1 - CLOSE_SPAN);
    const closed = smoother(clamp((closing - delay) / CLOSE_SPAN, 0, 1));
    return opened * (1 - closed);
  }

  /* A leaf's height in its stack, as a CSS length: on top of the page block
     on the right before it turns, low on the left after. The block's
     thickness stays a var() so the browser re-solves it when the book
     changes size; a pixel value written here would go stale on a resize. */
  function leafHeight(index, turn) {
    const gap = mix((LEAF_COUNT - index) * LEAF_GAP, (index + 1) * LEAF_GAP, turn);
    return `calc(var(--thick) * ${(1 - turn).toFixed(4)} + ${gap.toFixed(2)}px)`;
  }

  /** 0 before `range.from`, 1 after `range.to`. */
  function between(step, range) {
    return clamp((step - range.from) / (range.to - range.from), 0, 1);
  }

  /* ---------- the tally sheet ---------- */

  function strokePath(index, d, isStrike) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("class", isStrike ? "nm-ink-stroke nm-ink-stroke--strike" : "nm-ink-stroke");
    path.setAttribute("pathLength", "1");
    path.setAttribute("d", d);
    path.style.setProperty("--i", String(index));
    return path;
  }

  /* Marks in fives: four uprights, then a strike through them. Each upright
     leans a little, by its position, so the row reads as a hand's work. */
  function markPath(position) {
    const group = Math.floor(position / MARK.group);
    const inGroup = position % MARK.group;
    const left = group * (MARK.step * (MARK.group - 1) + MARK.groupGap);
    if (inGroup === MARK.group - 1) {
      return { d: `M${left - 3} ${MARK.height - 5} L${left + MARK.step * 3 + 5} 5`, isStrike: true };
    }
    const x = left + inGroup * MARK.step + 2;
    const lean = ((position * 7) % 5) - 2;
    return { d: `M${x + lean * 0.5} 2 L${x - lean * 0.5} ${MARK.height - 2}`, isStrike: false };
  }

  function buildTallyRow(row, firstIndex) {
    const wrap = document.createElement("div");
    wrap.className = "nm-tally-row";
    const name = document.createElement("span");
    name.textContent = row.job;
    const svg = document.createElementNS(SVG_NS, "svg");
    const groups = Math.ceil(row.marks / MARK.group);
    const width = groups * (MARK.step * (MARK.group - 1) + MARK.groupGap);
    svg.setAttribute("viewBox", `-4 0 ${width + 4} ${MARK.height}`);
    for (let position = 0; position < row.marks; position++) {
      const mark = markPath(position);
      svg.append(strokePath(firstIndex + position, mark.d, mark.isStrike));
    }
    wrap.append(name, svg);
    return wrap;
  }

  function buildTallySheet(host) {
    const total = TALLY_ROWS.reduce((sum, row) => sum + row.marks, 0);
    TALLY_ROWS.reduce((firstIndex, row) => {
      host.append(buildTallyRow(row, firstIndex));
      return firstIndex + row.marks;
    }, 0);
    host.style.setProperty("--n", String(total));
  }

  /* ---------- the stage ---------- */

  function startStage(story) {
    const stage = story.querySelector("[data-nm-stage]");
    const rig = story.querySelector("[data-nm-rig]");
    const tallySheet = story.querySelector("[data-nm-tallysheet]");
    const ticks = story.querySelector("[data-nm-ticks]");
    const steps = [...story.querySelectorAll("[data-nm-step]")];
    const railSteps = [...story.querySelectorAll("[data-nm-rail-step]")];
    const leaves = [...story.querySelectorAll("[data-nm-leaf]")]
      .sort((a, b) => Number(a.dataset.nmLeaf) - Number(b.dataset.nmLeaf));
    if (!stage || !rig || steps.length !== POSES.length || leaves.length !== LEAF_COUNT) return;

    if (tallySheet) buildTallySheet(tallySheet);
    if (ticks) ticks.style.setProperty("--n", String(ticks.querySelectorAll(".nm-ink-stroke").length));

    const state = { step: -1, shown: -1, tilt: { x: 0, y: 0 }, aim: { x: 0, y: 0 }, frame: 0, last: 0, railStep: -1 };

    /* The line on screen the reader is looking at. Beside the text it is the
       middle of the window; stacked above the text it is the middle of what
       is left below the plate. */
    function readingLine() {
      const box = stage.getBoundingClientRect();
      const isStacked = box.width > window.innerWidth * 0.8;
      return isStacked ? (box.bottom + window.innerHeight) / 2 : window.innerHeight / 2;
    }

    function targetStep() {
      const centres = steps.map((el) => {
        const box = el.getBoundingClientRect();
        return box.top + box.height / 2;
      });
      const progress = stepProgress(centres, readingLine());
      return reducedMotion ? Math.round(progress) : dwell(progress);
    }

    function markRail(step) {
      const nearest = Math.round(step);
      if (nearest === state.railStep) return;
      state.railStep = nearest;
      railSteps.forEach((el) => el.classList.toggle("is-on", Number(el.dataset.nmRailStep) === nearest));
    }

    function paint(step) {
      const pose = poseAt(step);
      const turns = leaves.map((leaf, index) => leafTurn(index, step));
      rig.style.setProperty("--open", turns[0].toFixed(4));
      rig.style.setProperty("--rx", (pose.rx - state.tilt.y * TILT_DEGREES).toFixed(2) + "deg");
      rig.style.setProperty("--ry", (pose.ry + state.tilt.x * TILT_DEGREES).toFixed(2) + "deg");
      rig.style.setProperty("--grow", pose.grow.toFixed(4));
      leaves.forEach((leaf, index) => {
        const turn = turns[index];
        leaf.style.setProperty("--turn", turn.toFixed(4));
        leaf.style.setProperty("--z", leafHeight(index, turn));
        leaf.style.setProperty("--lift", Math.sin(Math.PI * turn).toFixed(3));
      });
      if (tallySheet) tallySheet.style.setProperty("--t", between(step, TALLY_DRAW).toFixed(3));
      if (ticks) ticks.style.setProperty("--t", between(step, TICKS_DRAW).toFixed(3));
      markRail(step);
    }

    function tick(now) {
      const dt = Math.min((now - state.last) / 1000, 0.1);
      state.last = now;
      const target = targetStep();
      const step = reducedMotion || state.step < 0 ? target : mix(state.step, target, Math.min(1, FOLLOW * dt));
      const tilt = {
        x: mix(state.tilt.x, state.aim.x, Math.min(1, TILT_FOLLOW * dt)),
        y: mix(state.tilt.y, state.aim.y, Math.min(1, TILT_FOLLOW * dt)),
      };
      const moved = Math.abs(step - state.shown) + Math.abs(tilt.x - state.tilt.x) + Math.abs(tilt.y - state.tilt.y);
      state.step = step;
      state.tilt = tilt;
      if (moved > SETTLED) {
        state.shown = step;
        paint(step);
      }
      state.frame = requestAnimationFrame(tick);
    }

    function run() {
      if (state.frame) return;
      state.last = performance.now();
      state.frame = requestAnimationFrame(tick);
    }

    function pause() {
      cancelAnimationFrame(state.frame);
      state.frame = 0;
    }

    /* The book tips a few degrees toward a pointer over the plate. */
    if (!reducedMotion) {
      stage.addEventListener("pointermove", (event) => {
        if (event.pointerType !== "mouse") return;
        const box = stage.getBoundingClientRect();
        state.aim = {
          x: clamp(((event.clientX - box.left) / box.width) * 2 - 1, -1, 1),
          y: clamp(((event.clientY - box.top) / box.height) * 2 - 1, -1, 1),
        };
      });
      stage.addEventListener("pointerleave", () => { state.aim = { x: 0, y: 0 }; });
    }

    /* Run only while the plate can be seen: not on another page of the site,
       and not once the reader has scrolled past the story. */
    new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) run();
      else pause();
    }).observe(stage);
  }

  /* ---------- links that land on a section of this page ----------
     The site's router owns every internal link and settles the URL on a
     clean path, so a plain #fragment would be swallowed. These links carry
     the section in data-nm-goto instead: the router shows the page, and
     once it has, this brings the section up. Without the script the link
     still opens the page, at its top. */
  const ROUTER_SETTLE_FRAMES = 2;

  function afterFrames(count, run) {
    if (count <= 0) { run(); return; }
    requestAnimationFrame(() => afterFrames(count - 1, run));
  }

  document.addEventListener("click", (event) => {
    const link = event.target && event.target.closest ? event.target.closest("[data-nm-goto]") : null;
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = document.getElementById(link.dataset.nmGoto);
    if (!target) return;
    afterFrames(ROUTER_SETTLE_FRAMES, () => {
      target.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
    });
  });

  const story = document.querySelector("[data-nm-story]");
  if (story) startStage(story);
})();
