/* Everything the dashboard says about a posture class, in one place.

   `tier` maps each class onto the reserved status scale (good → critical),
   matching the backend's QUALITY weights, so a class is never told apart
   by an invented hue — the name and icon always travel with the colour. */

export const TIERS = {
  good:     { color: '#0CA30C', icon: '●', label: 'Good' },
  warning:  { color: '#FAB219', icon: '▲', label: 'Fair' },
  serious:  { color: '#EC835A', icon: '◆', label: 'Poor' },
  critical: { color: '#D03B3B', icon: '■', label: 'Bad' },
  idle:     { color: '#E2DDD2', icon: '○', label: 'Away' },
};

export const POSTURES = {
  upright: {
    name: 'Upright', icon: '✓', tier: 'good',
    seat: 'Weight shared evenly across both sit bones and the thighs.',
    backrest: 'Back supported evenly from shoulder blades to lumbar.',
  },
  lean_left: {
    name: 'Leaning left', icon: '←', tier: 'warning',
    seat: 'More load on the left sit bone than the right.',
    backrest: 'The left side of your back is carrying the load.',
    dual: 'Your weight has shifted onto the left sit bone. The back isn’t touching the backrest.',
  },
  lean_right: {
    name: 'Leaning right', icon: '→', tier: 'warning',
    seat: 'More load on the right sit bone than the left.',
    backrest: 'The right side of your back is carrying the load.',
    dual: 'Your weight has shifted onto the right sit bone. The back isn’t touching the backrest.',
  },
  cross_leg_left: {
    name: 'Legs crossed · left', icon: '⤩', tier: 'warning',
    seat: 'Left leg crossed — the pelvis tilts and the thighs load unevenly.',
    backrest: 'A crossed left leg twists the pelvis, which shows up as a twist across your back.',
    dual: 'Left leg crossed over, sitting up off the backrest — the thighs load unevenly and the pelvis tilts.',
  },
  cross_leg_right: {
    name: 'Legs crossed · right', icon: '⤪', tier: 'warning',
    seat: 'Right leg crossed — the pelvis tilts and the thighs load unevenly.',
    backrest: 'A crossed right leg twists the pelvis, which shows up as a twist across your back.',
    dual: 'Right leg crossed over, sitting up off the backrest — the thighs load unevenly and the pelvis tilts.',
  },
  lean_forward: {
    name: 'Leaning forward', icon: '↑', tier: 'serious',
    seat: 'Weight has moved forward onto the thighs.',
    backrest: 'Leaning away from the backrest.',
  },
  perch_edge: {
    name: 'Perched on the edge', icon: '⤒', tier: 'serious',
    seat: 'Only the front of the seat is loaded — no thigh or back support.',
    backrest: 'Sitting forward on the seat edge, back unsupported.',
  },
  slouch_back: {
    name: 'Slouching', icon: '↘', tier: 'critical',
    seat: 'Hips slid forward and weight rolled back onto the tailbone.',
    backrest: 'Upper back pressed in, lumbar off the backrest — a rounded spine.',
  },
  empty: {
    name: 'Empty', icon: '○', tier: 'idle',
    seat: 'Nobody on the seat.',
    backrest: 'Nobody against the backrest.',
  },
  no_contact: {
    name: 'No back contact', icon: '○', tier: 'idle',
    seat: '',
    backrest: 'Nothing is touching the backrest. Leaning forward, perching and an empty chair all look like this, so the model can’t tell them apart.',
  },
};

/* The dual model's classes (seat + backrest together). lean_left, lean_right
   and the two cross_leg classes above are shared with the single-mat models. */
Object.assign(POSTURES, {
  upright_ergonomic: {
    name: 'Upright', icon: '✓', tier: 'good',
    dual: 'Sitting tall and back in the seat, weight even on both sit bones, lower back against the backrest.',
  },
  normal_relaxed: {
    name: 'Relaxed', icon: '✓', tier: 'good',
    dual: 'A natural, relaxed sit with the back resting lightly on the backrest. Fine for most of the day.',
  },
  lean_back_recline: {
    name: 'Reclining', icon: '↖', tier: 'warning',
    dual: 'Leaning back into the backrest, with more of the load on it. Fine for a break, not for long stretches.',
  },
  cross_leg_left_recline: {
    name: 'Legs crossed · left, reclined', icon: '⤩', tier: 'warning',
    dual: 'Left leg crossed while leaning back — the pelvis tilts and the back twists against the backrest.',
  },
  cross_leg_right_recline: {
    name: 'Legs crossed · right, reclined', icon: '⤪', tier: 'warning',
    dual: 'Right leg crossed while leaning back — the pelvis tilts and the back twists against the backrest.',
  },
  lean_forward_no_back: {
    name: 'Leaning forward', icon: '↑', tier: 'serious',
    dual: 'Weight moved forward onto the thighs and the back has left the backrest.',
  },
  perch_front_edge: {
    name: 'Perched on the edge', icon: '⤒', tier: 'serious',
    dual: 'Only the front of the seat is loaded and nothing touches the backrest — no thigh or back support.',
  },
  slouch_lumbar_left: {
    name: 'Slouching · left', icon: '↙', tier: 'critical',
    dual: 'Hips slid forward and the lower back rounded off the backrest, sagging to the left.',
  },
  slouch_lumbar_right: {
    name: 'Slouching · right', icon: '↘', tier: 'critical',
    dual: 'Hips slid forward and the lower back rounded off the backrest, sagging to the right.',
  },
  empty_seat: {
    name: 'Empty', icon: '○', tier: 'idle',
    dual: 'Nobody on the seat.',
  },
});

/* Display order for the dual model's classes, best first. Leg-cross detection
   (cross_leg_left/right and their reclined versions) is disabled on the
   backend — see DISABLED_CLASSES in backend/app/ml.py — so those four are
   left out here too; the model never reports them, and listing them would
   just show a permanent 0%. */
export const DUAL_ORDER = [
  'upright_ergonomic', 'normal_relaxed', 'lean_back_recline',
  'lean_left', 'lean_right',
  'lean_forward_no_back', 'perch_front_edge',
  'slouch_lumbar_left', 'slouch_lumbar_right', 'empty_seat',
];

export const postureOf = (key) =>
  POSTURES[key] ?? { name: key ?? 'Waiting…', icon: '○', tier: 'idle', seat: '', backrest: '', dual: '' };

export const tierOf = (key) => TIERS[postureOf(key).tier];

/* Copy that changes with where the mat is mounted. */
export const MODE_COPY = {
  seat: {
    label: 'Seat',
    mapTitle: 'Seat pressure map',
    mapSubtitle: '10 × 10 sensor matrix under you, viewed from above',
    axes: { top: 'Front of seat', bottom: 'Back of seat', left: 'Left', right: 'Right' },
    vert: { name: 'Front ↔ back', neg: 'Back', pos: 'Front' },
    occupied: 'Seated',
    emptyText: 'No one on the seat',
  },
  backrest: {
    label: 'Backrest',
    mapTitle: 'Backrest pressure map',
    mapSubtitle: '10 × 10 sensor matrix behind you, viewed from behind the chair',
    axes: { top: 'Shoulders', bottom: 'Lower back', left: 'Left', right: 'Right' },
    vert: { name: 'Upper ↔ lower', neg: 'Lower', pos: 'Upper' },
    occupied: 'Back supported',
    emptyText: 'Nothing against the backrest',
  },
  dual: {
    label: 'Seat + back',
    mapTitle: 'Seat & backrest pressure',
    mapSubtitle: '10 × 10 seat mat (viewed from above) and 4 × 4 backrest mat, read together',
    axes: { top: 'Front of seat', bottom: 'Back of seat', left: 'Left', right: 'Right' },
    vert: { name: 'Front ↔ back', neg: 'Back', pos: 'Front' },
    occupied: 'Seated',
    emptyText: 'No one on the seat',
  },
};

/* The engineered features each model computes, in plain words. */
export const FEATURES = {
  total_load:     { name: 'Total load', unit: 'counts', hint: 'Sum of all cells above the noise threshold' },
  contact:        { name: 'Contact', fmt: 'flag', hint: 'Load cleared the model’s contact gate' },
  contact_area:   { name: 'Contact area', unit: '/100', fmt: 'int', hint: 'Cells carrying load' },
  peak:           { name: 'Peak cell', unit: 'counts', hint: 'Highest single reading' },
  cop_x:          { name: 'Centre of pressure · x', unit: 'col', hint: 'Load-weighted column, 0 = left edge, 9 = right' },
  cop_y:          { name: 'Centre of pressure · y', unit: 'row', hint: 'Load-weighted row, 0 = front/top, 9 = back/bottom' },
  spread_x:       { name: 'Spread · x', unit: 'cells', hint: 'How widely load is spread side to side' },
  spread_y:       { name: 'Spread · y', unit: 'cells', hint: 'How widely load is spread front to back / top to bottom' },
  lr_imbalance:   { name: 'Left ↔ right', fmt: 'signed%', hint: '(right − left) ÷ total. + means right' },
  fb_imbalance:   { name: 'Front ↔ back', fmt: 'signed%', hint: '(front − back) ÷ total. + means front' },
  top_bottom:     { name: 'Upper ↔ lower', fmt: 'signed%', hint: '(upper − lower half) ÷ total. + means upper' },
  front_lr:       { name: 'Front half · L↔R', fmt: 'signed%', hint: 'Side-to-side balance of the front half alone' },
  back_lr:        { name: 'Back half · L↔R', fmt: 'signed%', hint: 'Side-to-side balance of the back half alone' },
  upper_lr:       { name: 'Upper half · L↔R', fmt: 'signed%', hint: 'Side-to-side balance of the upper back' },
  lower_lr:       { name: 'Lower half · L↔R', fmt: 'signed%', hint: 'Side-to-side balance of the lower back' },
  leg_cross_cue:  { name: 'Leg-cross cue', fmt: 'signed%', hint: 'Front-half L↔R minus back-half L↔R' },
  twist_cue:      { name: 'Twist cue', fmt: 'signed%', hint: 'Upper-back L↔R minus lower-back L↔R' },
  scapula_share:  { name: 'Shoulder-blade share', fmt: '%', hint: 'Share of load on the top four rows' },
  lumbar_share:   { name: 'Lumbar share', fmt: '%', hint: 'Share of load on the bottom three rows' },
  entropy:        { name: 'Load entropy', hint: '0 = one cell, 1 = perfectly even spread' },
  load_per_kg:    { name: 'Load per kg', unit: '/kg', hint: 'Total load ÷ the body weight you entered' },
};

/* The dual model's 26 engineered features: the same 10 for each mat (s_ = seat,
   b_ = backrest), a few seat-only and backrest-only ones, and 2 comparing them. */
const MAT_FEATURES = {
  log_load:   { name: 'Load (log)', hint: 'log(1 + total counts) after the noise threshold' },
  area:       { name: 'Contact area', fmt: 'int', hint: 'Cells carrying load' },
  peak:       { name: 'Peak cell', unit: 'counts', hint: 'Highest single reading' },
  cop_x:      { name: 'Centre of pressure · x', fmt: '%', hint: '0% = left edge, 100% = right edge' },
  cop_y:      { name: 'Centre of pressure · y', fmt: '%', hint: '0% = first row (seat front / backrest top), 100% = last row' },
  spread_x:   { name: 'Spread · x', hint: 'Side-to-side spread of the load, in mat widths' },
  spread_y:   { name: 'Spread · y', hint: 'Front-to-back / top-to-bottom spread, in mat heights' },
  lr_balance: { name: 'Left ↔ right', fmt: 'signed%', hint: 'Right half − left half, as a share of the load. + means right' },
  fb_balance: { name: 'First ↔ second half', fmt: 'signed%', hint: 'First rows − last rows. Seat: + means front · backrest: + means top' },
  entropy:    { name: 'Load entropy', hint: '0 = one cell, 1 = perfectly even spread' },
};
for (const [k, f] of Object.entries(MAT_FEATURES)) {
  FEATURES[`s_${k}`] = { ...f, name: `Seat · ${f.name}` };
  FEATURES[`b_${k}`] = { ...f, name: `Back · ${f.name}` };
}
Object.assign(FEATURES, {
  s_front_lr:      { name: 'Seat · front half L↔R', fmt: 'signed%', hint: 'Side-to-side balance of the front half alone' },
  s_back_lr:       { name: 'Seat · back half L↔R', fmt: 'signed%', hint: 'Side-to-side balance of the back half alone' },
  s_leg_cross_cue: { name: 'Seat · leg-cross cue', fmt: 'signed%', hint: 'Front-half L↔R minus back-half L↔R' },
  b_contact:       { name: 'Back contact', fmt: 'flag', hint: 'The backrest load cleared its contact gate' },
  x_back_share:    { name: 'Backrest share of load', fmt: '%', hint: 'Backrest load ÷ (seat + backrest load)' },
  x_cop_dx:        { name: 'Trunk off-axis', fmt: 'signed%', hint: 'Seat centre x − backrest centre x. Non-zero = trunk off to one side of the hips' },
});

export function formatFeature(key, v) {
  if (v == null || Number.isNaN(v)) return '—';
  const f = FEATURES[key]?.fmt;
  if (f === 'flag') return v >= 0.5 ? 'yes' : 'no';
  if (f === 'int') return String(Math.round(v));
  if (f === '%') return `${(v * 100).toFixed(0)}%`;
  if (f === 'signed%') {
    const p = v * 100;
    return `${p > 0.5 ? '+' : p < -0.5 ? '−' : ''}${Math.abs(p).toFixed(0)}%`;
  }
  const a = Math.abs(v);
  return a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
}
