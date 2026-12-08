// Vehicle load for road mode: a dry friction clutch, a manual gearbox, the
// final drive and a car on a road. SI units: m, kg, s, N, N·m, rad/s.
// Speeds and torques on the engine side of the clutch are crankshaft values.
const GRAVITY = 9.81;
const AIR_DENSITY = 1.2;
// Below this road speed, rolling resistance and the brakes act as static
// friction: they hold the car up to their limit instead of reversing it.
const STANDSTILL = 0.05;
// Shaft speeds this close together can lock the clutch.
const LOCK_SLIP = 1;
// The disc's torsional damper spreads each firing pulse over about this time,
// so the clutch slips on sustained torque, not on single pressure peaks.
const DAMPER_TIME = 0.02;

export class Vehicle {
  constructor(spec) {
    this.spec = spec;
    this.speed = 0;
    this.clutchTorque = 0;
    this.locked = false;
    this.slip = 0;
    this.roadForce = 0;
    this.distance = 0;
    this.dampedTorque = 0;
  }

  get gears() { return this.spec.gearRatios.length; }

  // Crankshaft revolutions per wheel revolution in a gear; 0 in neutral.
  ratio(gear) {
    return gear >= 1 && gear <= this.gears ? this.spec.gearRatios[gear - 1] * this.spec.finalDrive : 0;
  }

  // Crankshaft speed that matches the road speed in a gear.
  gearOmega(gear) { return this.speed / this.spec.tireRadius * this.ratio(gear); }

  // Effective mass, including wheels and driveline turning with the car.
  get mass() { return this.spec.mass * (this.spec.rotatingMassFactor ?? 1); }

  // Grade and aerodynamic drag, positive against forward motion.
  resistance(grade) {
    const { spec, speed } = this;
    const climb = spec.mass * GRAVITY * Math.sin(Math.atan(grade / 100));
    return climb + 0.5 * AIR_DENSITY * spec.dragCoefficient * spec.frontalArea * speed * Math.abs(speed);
  }

  // Rolling resistance plus brake force at full application of `brake` (0–1).
  friction(brake) {
    return this.spec.rollingResistance * this.spec.mass * GRAVITY + brake * this.spec.maxBrakeDeceleration * this.spec.mass;
  }

  // Road acceleration from a net driving force, with friction that holds at rest.
  acceleration(drive, brake) {
    const friction = this.friction(brake);
    if (Math.abs(this.speed) > STANDSTILL) return (drive - Math.sign(this.speed) * friction) / this.mass;
    if (Math.abs(drive) <= friction) return 0;
    return (drive - Math.sign(drive) * friction) / this.mass;
  }

  // Advance the car by dt given the engine's net torque before the clutch.
  // Returns the torque the clutch takes from the crankshaft.
  couple(dt, engineOmega, engineTorque, engineInertia, { gear, clutch, brake, grade }) {
    const { spec } = this;
    const ratio = this.ratio(gear);
    const capacity = ratio > 0 ? Math.max(0, Math.min(1, clutch)) * spec.clutchTorque : 0;
    const toWheel = ratio * spec.drivetrainEfficiency / spec.tireRadius;
    const resistance = this.resistance(grade);
    const gearOmega = this.gearOmega(gear);
    this.slip = engineOmega - gearOmega;
    this.locked = false;
    let clutchTorque = 0;
    let breakaway = 0;

    if (capacity > 0 && Math.abs(this.slip) < LOCK_SLIP) {
      // Locked: engine and car accelerate together. Keep the lock while the
      // torque it needs stays inside the clutch's capacity.
      const carInertia = this.mass * (spec.tireRadius / ratio) ** 2 / spec.drivetrainEfficiency;
      const moving = Math.abs(this.speed) > STANDSTILL ? Math.sign(this.speed) : 1;
      const load = (resistance + moving * this.friction(brake)) / toWheel;
      const alpha = (engineTorque - load) / (engineInertia + carInertia);
      const needed = engineTorque - engineInertia * alpha;
      this.dampedTorque += (needed - this.dampedTorque) * -Math.expm1(-dt / DAMPER_TIME);
      if (Math.abs(this.dampedTorque) <= capacity) {
        this.locked = true;
        clutchTorque = needed;
      } else {
        breakaway = Math.sign(needed);
      }
    } else {
      this.dampedTorque = 0;
    }
    if (!this.locked && capacity > 0) {
      // Kinetic friction opposes the slip. A clutch breaking away from lock
      // slips in the direction of the torque that broke it.
      const direction = Math.abs(this.slip) > 0.05 || !breakaway ? Math.sign(this.slip) || Math.sign(engineTorque) : breakaway;
      clutchTorque = direction * capacity;
    }

    const drive = clutchTorque * toWheel - resistance;
    const accel = this.acceleration(drive, brake);
    this.speed += accel * dt;
    if (Math.abs(this.speed) <= STANDSTILL && Math.abs(drive) <= this.friction(brake)) this.speed = 0;
    this.distance += this.speed * dt;
    this.clutchTorque = clutchTorque;
    this.roadForce = resistance;
    return clutchTorque;
  }

  // After the engine step, pin a locked car to the crankshaft speed.
  follow(engineOmega, gear) {
    if (this.locked) this.speed = engineOmega * this.spec.tireRadius / this.ratio(gear);
  }
}
