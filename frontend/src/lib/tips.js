/* One-line coaching tip per posture, shown on the Home screen. */
const TIPS = {
  upright: 'Great. Keep your feet flat and shoulders relaxed.',
  upright_ergonomic: 'Great. Keep your feet flat and shoulders relaxed.',
  normal_relaxed: 'Comfortable and supported. Sit up a little taller now and then.',
  lean_back_recline: 'Fine for a rest. For focused work, bring the backrest closer to upright.',
  lean_left: 'Shift your weight back onto both sit bones evenly.',
  lean_right: 'Shift your weight back onto both sit bones evenly.',
  lean_forward: 'Slide back so your lower back touches the backrest, screen at eye level.',
  lean_forward_no_back: 'Slide back so your lower back touches the backrest, screen at eye level.',
  perch_edge: 'Sit all the way back so your thighs and back are supported.',
  perch_front_edge: 'Sit all the way back so your thighs and back are supported.',
  slouch_back: 'Roll your hips back, sit tall and let the backrest hold your lower back.',
  slouch_lumbar_left: 'Re-centre your hips and sit tall against the backrest.',
  slouch_lumbar_right: 'Re-centre your hips and sit tall against the backrest.',
  cross_leg_left: 'Uncross your legs and plant both feet flat on the floor.',
  cross_leg_right: 'Uncross your legs and plant both feet flat on the floor.',
  cross_leg_left_recline: 'Uncross your legs and plant both feet flat on the floor.',
  cross_leg_right_recline: 'Uncross your legs and plant both feet flat on the floor.',
};
export const tipFor = (posture) => TIPS[posture] ?? 'Sit down on the mat to start tracking.';
