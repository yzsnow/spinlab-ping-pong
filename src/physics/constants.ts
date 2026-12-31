// ITTF regulation SI constants (meters, kilograms, seconds)

export const PHYSICS_HZ = 480;
export const FIXED_DT = 1 / PHYSICS_HZ;

export const GRAVITY = 9.81;

// 40+ mm ABS ping-pong ball
export const BALL_MASS = 0.0027; // kg
export const BALL_RADIUS = 0.020; // m
export const BALL_AREA = Math.PI * BALL_RADIUS * BALL_RADIUS;
// Thin-walled hollow sphere moment of inertia: I = (2/3) * m * R^2
export const BALL_INERTIA = (2 / 3) * BALL_MASS * BALL_RADIUS * BALL_RADIUS;

// Fun-tuned arcade aerodynamics (light, readable curve without frustrating spin traps)
export const AIR_DENSITY = 1.225; // kg/m^3
export const DRAG_COEFF = 0.42;
export const MAGNUS_COEFF = 0.14;
export const SPIN_DECAY = 0.55; // 1/s smooth spin damping in air

// Optional realistic spin physics constants (enabled via settings.realisticSpin)
export const REALISTIC_MAGNUS_COEFF = 0.24;
export const REALISTIC_TABLE_FRICTION = 0.24;
export const REALISTIC_SPIN_DECAY = 0.36;

// Table dimensions (length 2.74m, width 1.525m, height 0.76m)
export const TABLE_HALF_WIDTH = 0.7625;
export const TABLE_HALF_LENGTH = 1.37;
export const TABLE_HEIGHT = 0.76;
export const TABLE_TOP_THICKNESS = 0.025;
export const TABLE_EDGE_BEVEL = 0.015;
// Clean, predictable arcade bounce (low friction so balls never skid unpredictably)
export const TABLE_RESTITUTION = 0.89;
export const TABLE_FRICTION = 0.06;

// Net dimensions (height 15.25cm, overhang 15.25cm each side -> total width 1.83m)
export const NET_HEIGHT = 0.1525;
export const NET_TOP_Y = TABLE_HEIGHT + NET_HEIGHT; // 0.9125 m
export const NET_HALF_WIDTH = 0.915;
export const NET_CORD_BAND = 0.018;

// Generous, fun-first paddle sweet spot & forgiving bounce response
export const PADDLE_RADIUS = 0.098;
export const PADDLE_RESTITUTION = 0.86;
export const PADDLE_FRICTION = 0.26;
export const PADDLE_TANGENTIAL_RESTITUTION = 0.08;

// Player hitting workspace bounds (meters)
export const PLAYER_BOUNDS = {
  minX: -1.12,
  maxX: 1.12,
  minY: 0.66,
  maxY: 1.52,
  minZ: 1.14,
  maxZ: 1.92,
};

// Arena floor / wall cutoffs
export const ARENA_MAX_X = 3.6;
export const ARENA_MAX_Z = 4.4;

export const PADDLE_HIT_COOLDOWN = 0.08; // seconds
export const NET_HIT_COOLDOWN = 0.06; // seconds
