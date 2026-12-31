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

// Aerodynamics
export const AIR_DENSITY = 1.225; // kg/m^3
export const DRAG_COEFF = 0.47;
export const MAGNUS_COEFF = 0.28; // Tuned for authentic visible topspin dip & backspin float
export const SPIN_DECAY = 0.45; // 1/s exponential spin damping in air

// Table dimensions (length 2.74m, width 1.525m, height 0.76m)
export const TABLE_HALF_WIDTH = 0.7625;
export const TABLE_HALF_LENGTH = 1.37;
export const TABLE_HEIGHT = 0.76;
export const TABLE_TOP_THICKNESS = 0.025;
export const TABLE_EDGE_BEVEL = 0.015;
// ITTF bounce spec: 30.5 cm drop rebounds ~23–26 cm (sqrt(0.242/0.305) ≈ 0.89)
export const TABLE_RESTITUTION = 0.89;
export const TABLE_FRICTION = 0.25;

// Net dimensions (height 15.25cm, overhang 15.25cm each side -> total width 1.83m)
export const NET_HEIGHT = 0.1525;
export const NET_TOP_Y = TABLE_HEIGHT + NET_HEIGHT; // 0.9125 m
export const NET_HALF_WIDTH = 0.915;
export const NET_CORD_BAND = 0.018;

// Paddle rubber/blade response
export const PADDLE_RADIUS = 0.084;
export const PADDLE_RESTITUTION = 0.84;
export const PADDLE_FRICTION = 0.78;
export const PADDLE_TANGENTIAL_RESTITUTION = 0.22;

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
