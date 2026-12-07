import { sampleCycle, wrapAngle } from './cycle.js';
import { prepare, polygon, line, circle, label, path } from './graphics.js';

import { drawCharge, drawFuelFilm, drawPort, drawPortFlame } from './gas-view.js';

const INTAKE = '#73cfde';
const EXHAUST = '#c3caca';
const FIRE = '#ffcb63';
const METAL = '#495a53';
const EDGE = '#82968a';
const CX = 270;
const RIM = 127;

function makeLayout(geometry, lip) {
  const { bore, stroke, rod, crank, clearance, area } = geometry;
  const pin = bore * 0.35;
  const skirt = bore * 0.62;
  const scale = Math.min(163 / bore, 320 / (pin + rod + stroke + bore * 0.13));
  const width = bore * scale;
  const left = CX - width / 2;
  const right = CX + width / 2;
  const gap = 0.001 * scale;
  const roofDepth = (clearance / area * scale - gap) / 0.47;
  const roof = [
    [left, RIM], [CX - width * 0.38, RIM], [CX - width * 0.09, RIM - roofDepth],
    [CX + width * 0.09, RIM - roofDepth], [CX + width * 0.38, RIM], [right, RIM],
  ];
  const valveAngle = Math.atan2(roofDepth, width * 0.29);
  const valveHeight = RIM - roofDepth * (0.38 - 0.235) / 0.29;
  const crownTdc = RIM + gap;
  const shaftY = crownTdc + (pin + rod + crank) * scale;
  const wheel = crank * scale + 8;
  const valveIntakeX = CX - width * 0.235;
  const valveExhaustX = CX + width * 0.235;
  const portY = 62;
  const intake = [[lip, portY], [left - 38, portY], [valveIntakeX - 18, valveHeight - 23], [valveIntakeX, valveHeight]];
  const exhaust = intake.map(([x, y]) => [2 * CX - x, y]);
  return {
    scale, width, left, right, pin: pin * scale, skirt: skirt * scale, crank: crank * scale,
    roof, valveAngle, valveHeight, valveIntakeX, valveExhaustX, intake, exhaust,
    shaftY, wheel, crownTdc, cylinderBottom: crownTdc + (stroke + skirt * 0.56) * scale,
  };
}

function valve(ctx, x, y, angle, travel, diameter, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  line(ctx, [[-diameter / 2, 0], [diameter / 2, 0]], color, 1.15);
  line(ctx, [[0, -56 + travel], [0, travel]], '#acbcb1', 4);
  const spring = Array.from({ length: 10 }, (_, index) => [
    index % 2 ? 8 : -8, -50 + travel + index * (22 - travel * 0.38) / 9,
  ]);
  line(ctx, spring, '#83968a', 2.3);
  line(ctx, [[-8, -54 + travel], [8, -54 + travel]], '#b6c4b8', 3);
  polygon(ctx, [
    [-diameter / 2, travel], [-diameter / 2 + 5, travel - 4], [diameter / 2 - 5, travel - 4],
    [diameter / 2, travel], [diameter / 2 - 2, travel + 2.5], [-diameter / 2 + 2, travel + 2.5],
  ], color);
  ctx.restore();
}

function assembly(ctx, layout, sample, opacity) {
  const angle = sample.angle * Math.PI / 180;
  const crown = layout.crownTdc + sample.position * layout.scale;
  const pinY = crown + layout.pin;
  const skirtY = crown + layout.skirt;
  const crankX = CX + Math.sin(angle) * layout.crank;
  const crankY = layout.shaftY - Math.cos(angle) * layout.crank;
  const { left, right, width, shaftY, wheel } = layout;
  // The actual micrometre clearance is subpixel at this scale.
  const offset = Math.max(-1.6, Math.min(1.6, sample.skirtOffset * layout.scale * 36));
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.save();
  ctx.translate(CX, shaftY);
  ctx.rotate(angle);
  polygon(ctx, [[-7, -wheel + 8], [7, -wheel + 8], [14, -5], [wheel * 0.58, 12], [wheel * 0.45, wheel * 0.60], [0, wheel * 0.78], [-wheel * 0.45, wheel * 0.60], [-wheel * 0.58, 12], [-14, -5]], '#7f7353', '#b9a875', 1.3);
  for (let tooth = 0; tooth < 12; tooth += 1) {
    const offset = tooth * Math.PI / 6;
    const x = Math.sin(offset);
    const y = Math.cos(offset);
    line(ctx, [[x * (wheel - 4), y * (wheel - 4)], [x * wheel, y * wheel]], '#9aab9e');
  }
  ctx.restore();

  line(ctx, [[CX + offset, pinY], [crankX, crankY]], '#263830', 17);
  line(ctx, [[CX + offset, pinY], [crankX, crankY]], '#a2b3a5', 11);
  line(ctx, [[CX + offset, pinY], [crankX, crankY]], '#d0d6ca', 2.5);
  circle(ctx, crankX, crankY, 8, '#b7c3b4', '#d2dacd');
  circle(ctx, crankX, crankY, 3.5, '#3e5245');
  ctx.translate(CX + offset, pinY);
  ctx.rotate(-offset * 0.005);
  ctx.translate(-CX, -pinY);
  polygon(ctx, [
    [left + 3, crown], [CX - width * 0.32, crown], [CX - width * 0.27, crown + 3],
    [CX - width * 0.16, crown + 3], [CX - width * 0.11, crown],
    [CX + width * 0.11, crown], [CX + width * 0.16, crown + 3],
    [CX + width * 0.27, crown + 3], [CX + width * 0.32, crown], [right - 3, crown],
    [right - 2, crown + width * 0.26], [right - 7, skirtY], [right - width * 0.25, skirtY],
    [right - width * 0.32, skirtY - width * 0.10], [left + width * 0.32, skirtY - width * 0.10],
    [left + width * 0.25, skirtY], [left + 7, skirtY], [left + 2, crown + width * 0.26],
  ], '#a3b0a3', '#dbe1d6', 1.3);
  polygon(ctx, [[left + 10, crown + width * 0.21], [right - 10, crown + width * 0.21], [right - width * 0.22, skirtY - 5], [left + width * 0.22, skirtY - 5]], '#879b8c');
  for (const fraction of [0.07, 0.11, 0.155]) {
    line(ctx, [[left + 3, crown + width * fraction], [right - 3, crown + width * fraction]], '#4e6858', 2.1);
  }
  circle(ctx, CX, pinY, 10, '#c6d1c3', '#6a8171', 2);
  circle(ctx, CX, pinY, 4.5, '#466051');
  ctx.restore();
}

function equipment(ctx, layout, active, starter) {
  const y = layout.shaftY + 1;
  const x = starter ? 72 : 381;
  const color = active ? FIRE : '#879c91';
  line(ctx, [[starter ? x + 87 : x - 19, y], [CX, y]], '#677f70', 6);
  polygon(ctx, [[x, y - 10], [x + 8, y - 17], [x + 78, y - 17], [x + 86, y - 10], [x + 86, y + 10], [x + 78, y + 17], [x + 8, y + 17], [x, y + 10]], active ? '#4b452e' : '#2c3d35', color, 1.3);
  label(ctx, starter ? 'STARTER' : 'DYNO', x + 43, y + 4, color, 'center', 12);
}

function chamberFlash(cycle, angle, onset, pulse, decay) {
  if (onset === null || angle < onset + 4) return 0;
  const strength = cycle.samples[onset / 4 + 1][pulse];
  return strength * Math.exp(-(angle - onset - 4) / (6 * cycle.rpm * decay));
}

export function drawEngine(canvas, sample, bench, angularSweep, cycle = bench.cycle, zoomed = false, liveView = true, exhaustExposure = null) {
  const viewport = prepare(canvas);
  if (!viewport) return;
  const { ctx, width, height } = viewport;
  const compact = width < 285;
  const lip = compact ? 106 : 49;
  const geometry = cycle.geometry;
  const layout = makeLayout(geometry, lip);
  const viewTop = zoomed ? Math.min(layout.roof[2][1] - 25, 45) : 0;
  const viewHeight = zoomed ? layout.crownTdc + geometry.stroke * layout.scale + 15 - viewTop : 482;
  const viewWidth = zoomed ? layout.width * 1.30 : compact ? 418 : 540;
  const scale = Math.min(width / viewWidth, height / viewHeight);
  ctx.translate(width / 2 - CX * scale, (height - viewHeight * scale) / 2 - viewTop * scale);
  ctx.scale(scale, scale);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const { left, right, shaftY, wheel, cylinderBottom } = layout;
  const bottomY = shaftY + wheel + 13;
  const caseLeft = Math.min(left - 17, CX - wheel - 14);
  const caseRight = 2 * CX - caseLeft;
  const roofCenter = layout.roof[2][1];
  const top = Math.min(35, roofCenter - 25);
  const crown = layout.crownTdc + sample.position * layout.scale;
  const bin = Math.min(179, Math.floor(sample.angle / 4));
  const trace = cycle.rollTrace;
  const roll = liveView || !trace || bench.rpm === 0 ? bench.roll :
    trace[bin] + (trace[bin + 1] - trace[bin]) * (sample.angle / 4 - bin);

  ctx.setLineDash([6, 6]);
  line(ctx, [[CX, 18], [CX, Math.min(473, bottomY + 15)]], '#40554a');
  ctx.setLineDash([]);
  equipment(ctx, layout, bench.dynoTorque > 0.2, false);
  const baseY = bottomY + 16;
  line(ctx, [[caseLeft - 20, baseY + 3], [caseRight + 20, baseY + 3]], '#85968c', 4);
  for (const x of [caseLeft + 20, caseRight - 20]) {
    const dx = x - CX;
    const dy = bottomY - shaftY;
    const tip = [CX + dx * Math.cos(roll) - dy * Math.sin(roll), shaftY + dx * Math.sin(roll) + dy * Math.cos(roll)];
    line(ctx, [[x, baseY], tip], '#687c70', 10);
    line(ctx, [[x - 7, baseY], [x + 7, baseY]], '#a2b3a5', 2);
  }
  ctx.save();
  ctx.translate(CX, shaftY);
  ctx.rotate(roll);
  ctx.translate(-CX, -shaftY);
  equipment(ctx, layout, bench.cranking, true);

  const housing = [
    [lip, 49], [left - 37, 49], [left - 17, top], [right + 17, top], [right + 37, 49], [2 * CX - lip, 49],
    [2 * CX - lip, 75], [right + 39, 75], [right + 15, 106], [right + 11, cylinderBottom - 17],
    [caseRight, shaftY - wheel * 0.40], [caseRight, shaftY + wheel * 0.53], [caseRight - 16, bottomY],
    [caseLeft + 16, bottomY], [caseLeft, shaftY + wheel * 0.53], [caseLeft, shaftY - wheel * 0.40],
    [left - 11, cylinderBottom - 17], [left - 15, 106], [left - 39, 75], [lip, 75],
  ];
  polygon(ctx, housing, METAL, EDGE, 1.4);
  polygon(ctx, [[left, RIM], [right, RIM], [right, cylinderBottom], [caseRight - 7, shaftY - wheel * 0.33], [caseRight - 7, shaftY + wheel * 0.48], [caseRight - 22, bottomY - 6], [caseLeft + 22, bottomY - 6], [caseLeft + 7, shaftY + wheel * 0.48], [caseLeft + 7, shaftY - wheel * 0.33], [left, cylinderBottom]], '#182722', '#72887a', 1.3);
  drawPort(ctx, layout.intake, sample, true, bench.rpm > 0);
  drawPort(ctx, layout.exhaust, sample, false, bench.rpm > 0);
  if (bench.rpm > 0) {
    const reverse = sample.intakeFlow < -0.00003 ? sample.intakeGlow : 0;
    drawPortFlame(ctx, layout.intake, sample.intakeGlow, reverse, reverse, true);
    // At real speed a whole flash can pass between display refreshes.
    const glow = exhaustExposure ?? sample;
    drawPortFlame(ctx, layout.exhaust, Math.max(sample.headerGlow, glow.headerGlow), Math.max(sample.tailGlow, glow.tailGlow),
      Math.max(exhaustExposure?.outletFlame ?? 0, sample.exhaustFlow > 0 ? sample.outletFlame : 0), false);
  }
  drawCharge(ctx, layout, sample, cycle, crown, bench.rpm > 0);
  if (bench.rpm > 0) {
    const knock = chamberFlash(cycle, sample.angle, cycle.knockAt, 'knockPulse', 0.0017);
    const auto = chamberFlash(cycle, sample.angle, cycle.autoAt, 'autoPulse', 0.0012);
    if (knock > 0.04 || auto > 0.04) {
      const x = knock > auto ? left + layout.width * 0.16 : CX + layout.width * 0.12;
      const roofY = RIM + (roofCenter - RIM) * (0.38 - Math.abs((x - CX) / layout.width)) / 0.29;
      const y = roofY + (crown - roofY) * (knock > auto ? 0.65 : 0.2);
      ctx.save();
      path(ctx, [...layout.roof, [right, crown], [left, crown]]);
      ctx.closePath();
      ctx.clip();
      const size = 1.5 + 4 * Math.max(knock, auto);
      if (knock > auto) {
        for (const shift of [0, size]) {
          line(ctx, [[x + shift + size, y - size], [x + shift, y], [x + shift + size, y + size]], '#ffe8a6', 1.4);
        }
      } else {
        circle(ctx, x, y, size, '#ffad58', '#fff09b', 1);
      }
      ctx.restore();
    }
  }
  circle(ctx, CX, shaftY, wheel, '#2b4136', '#819689', 1.4);
  circle(ctx, CX, shaftY, wheel - 7, '#32493d', '#56705f');

  if (angularSweep > 23) {
    for (const fraction of [0.84, 0.61, 0.38, 0.16]) {
      const prior = sampleCycle(cycle, wrapAngle(sample.angle - fraction * Math.min(angularSweep, 340)));
      assembly(ctx, layout, prior, 0.14);
    }
  }
  assembly(ctx, layout, sample, angularSweep > 85 ? 0.78 : 1);
  if (bench.rpm > 0 && sample.skirtImpact > 0.035) {
    const side = Math.sign(sample.skirtSide);
    const x = side < 0 ? left : right;
    const y = Math.min(cylinderBottom - 6, crown + 0.68 * layout.skirt);
    ctx.save();
    ctx.globalAlpha = Math.min(1, 2.5 * sample.skirtImpact);
    line(ctx, [[x, y - 5], [x, y + 5]], '#e4dfc9', 2);
    line(ctx, [[x + 3 * side, y - 4], [x + 6 * side, y - 6]], '#d5d9c8', 1.5);
    line(ctx, [[x + 3 * side, y + 4], [x + 6 * side, y + 6]], '#d5d9c8', 1.5);
    ctx.restore();
  }

  valve(ctx, layout.valveIntakeX, layout.valveHeight, -layout.valveAngle, sample.intake * layout.scale / 1000, layout.width * 0.34, '#bdd0c5');
  valve(ctx, layout.valveExhaustX, layout.valveHeight, layout.valveAngle, sample.exhaust * layout.scale / 1000, layout.width * 0.29, '#abb9b0');

  line(ctx, [[CX, roofCenter - 51], [CX, roofCenter + 2]], '#bec9bc', 4);
  polygon(ctx, [[CX - 6, roofCenter - 48], [CX + 6, roofCenter - 48], [CX + 6, roofCenter - 22], [CX + 10, roofCenter - 19], [CX + 10, roofCenter - 12], [CX - 10, roofCenter - 12], [CX - 10, roofCenter - 19], [CX - 6, roofCenter - 22]], '#e4dfc9', '#a9b5a5');
  for (const y of [-41, -35, -29]) line(ctx, [[CX - 6, roofCenter + y], [CX + 6, roofCenter + y]], '#98a69a', 1.25);
  drawFuelFilm(ctx, layout, crown, bench.rpm > 0 ? sample : bench.physicalSample);
  const relative = sample.angle - cycle.sparkAt;
  if (cycle.ignition && bench.rpm > 0 && relative >= -1 && relative <= 8) {
    polygon(ctx, [[CX - 2, roofCenter + 1], [CX - 5, roofCenter + 13], [CX, roofCenter + 9], [CX + 4, roofCenter + 13], [CX + 3, roofCenter + 6], [CX + 8, roofCenter + 4]], '#fff2a1');
  }

  if (zoomed) { ctx.restore(); return; }
  label(ctx, 'INTAKE', compact ? 77 : 25, 42, INTAKE, 'left', compact ? 18 : 15);
  label(ctx, 'EXHAUST', compact ? 463 : 515, 42, EXHAUST, 'right', compact ? 18 : 15);
  label(ctx, 'SPARK PLUG', CX, Math.max(12, roofCenter - 58), '#c9d6ce', 'center', 12);
  ctx.restore();
}
