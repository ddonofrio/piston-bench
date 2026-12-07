import { clamp } from './cycle.js';
import { circle, line, path, polygon } from './graphics.js';
import { PLUG_FOULING_MASS } from './fuel-film.js';

// The same tracer palette follows a parcel through either port and the cylinder.
const FILL = [[47, 67, 82], [16, 125, 131], [113, 118, 119]];
const MARK = [[145, 180, 203], [110, 238, 224], [214, 216, 208]];
const FLAME = '#ffeda6';

export function gasColor(products, raw, bright = false) {
  const [air, mix, spent] = bright ? MARK : FILL;
  const burned = clamp(products, 0, 1);
  const fuel = clamp(raw / Math.max(0.0001, 1 - burned) / 0.061, 0, 1);
  const rgb = air.map((v, i) => Math.round(((1 - fuel) * v + fuel * mix[i]) * (1 - burned) + burned * spent[i]));
  return 'rgb(' + rgb.join(',') + ')';
}

function roofStations(roof) {
  const stations = [];
  for (let i = 1; i < roof.length; i++) {
    const [x0, y0] = roof[i - 1];
    const [x1, y1] = roof[i];
    for (let j = 0; j < 5; j++) stations.push([x0 + (x1 - x0) * j / 5, y0 + (y1 - y0) * j / 5]);
  }
  stations.push(roof.at(-1));
  return stations;
}

// Set the projected area of the burned zone from the thermodynamic volume fraction.
export function flameBoundary(roof, crown, fraction, chargeSpeed, variation, thermalOrigin = 0) {
  const stations = roofStations(roof);
  const left = roof[0][0];
  const width = roof.at(-1)[0] - left;
  const plugX = left + width * (0.5 + 0.12 * thermalOrigin);
  const interval = roof.findIndex(([x]) => x >= plugX);
  const [x0, y0] = roof[interval - 1], [x1, y1] = roof[interval];
  const plugY = y0 + (y1 - y0) * (plugX - x0) / (x1 - x0);
  const tumble = chargeSpeed / (chargeSpeed + 11);
  const depths = new Float64Array(stations.length);
  let total = 0;
  for (let i = 1; i < stations.length; i++) {
    total += (stations[i][0] - stations[i - 1][0]) * (crown - (stations[i][1] + stations[i - 1][1]) / 2);
  }
  const target = clamp(fraction, 0, 1) * total;
  const axial = 0.86 + 0.38 * tumble;
  function areaAt(radius) {
    let area = 0;
    const center = plugX + radius * (0.25 * tumble + 0.08 * variation);
    for (let i = 0; i < stations.length; i++) {
      const [x, y] = stations[i];
      const dx = (x - center) / radius;
      const wrinkles = 1 + (0.017 + 0.085 * tumble) * Math.sin((x - plugX) / width * 17 + variation * 2);
      depths[i] = Math.abs(dx) >= 1 ? 0 : clamp(plugY + axial * radius * Math.sqrt(1 - dx * dx) * wrinkles - y, 0, crown - y);
      if (i) area += (x - stations[i - 1][0]) * (depths[i] + depths[i - 1]) / 2;
    }
    return area;
  }
  let lo = 0;
  let hi = 3 * (width + crown - plugY);
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (areaAt(mid) < target) lo = mid;
    else hi = mid;
  }
  areaAt((lo + hi) / 2);
  const front = stations.map(([x, y], i) => [x, y + depths[i]]);
  return { stations, front };
}

export function drawCharge(ctx, layout, sample, cycle, crown, moving) {
  const { roof, left, right, width } = layout;
  const chamber = [...roof, [right, crown], [left, crown]];
  const freshFuel = sample.fuelFraction / Math.max(0.0001, 1 - sample.products);
  const newlyBurned = sample.newHotVolume;
  const residual = clamp((sample.hotVolume - newlyBurned) / Math.max(0.0001, 1 - newlyBurned), 0, 1);
  polygon(ctx, chamber, gasColor(residual, freshFuel * (1 - residual)), '#92a498');
  ctx.save();
  path(ctx, chamber);
  ctx.closePath();
  ctx.clip();
  const tumble = sample.chargeSpeed / (sample.chargeSpeed + 11);
  const centerY = (roof[2][1] + crown) / 2;
  const halfHeight = (crown - roof[2][1]) * 0.45;
  // Each marker stands for a comparable charge mass. Light throttle leaves fewer.
  const count = clamp(Math.round(sample.mass / 0.000009), 1, 65);
  const phase = moving ? sample.angle / 150 * (0.45 + tumble) : 0;
  for (let i = 0; i < count; i++) {
    const theta = i * 2.39996 + phase;
    const radial = Math.sqrt((i + 0.5) / count);
    const x = (left + right) / 2 + 0.49 * width * radial * Math.cos(theta);
    const y = centerY + halfHeight * radial * Math.sin(theta);
    const isProduct = ((i * 37 + 3) % 101) / 101 < residual;
    if (isProduct) line(ctx, [[x - 1.4, y], [x + 1.4, y - 0.65]], gasColor(1, 0, true), 1.2);
    else circle(ctx, x, y, 1.2, gasColor(0, freshFuel, true));
  }
  if (newlyBurned > 0.00005) {
    const { stations, front } = flameBoundary(roof, crown, newlyBurned, sample.chargeSpeed, cycle.variation, sample.thermalOrigin);
    polygon(ctx, [...stations, ...front.toReversed()], gasColor(1, 0));
    for (let i = 1; i < front.length; i++) {
      const [x, y] = front[i];
      const depth = y - stations[i][1];
      if (depth > 4 && i % 2 === 0) {
        const tickY = y - depth * (0.18 + ((i * 17) % 11) / 17);
        line(ctx, [[x - 1.7, tickY + 0.6], [x + 1.7, tickY - 0.6]], gasColor(1, 0, true), 1.2);
      }
      if (moving && sample.burnRate > 1e-10 && ((depth > 0.1 && y < crown - 0.1) ||
        (front[i - 1][1] > stations[i - 1][1] + 0.1 && front[i - 1][1] < crown - 0.1))) {
        line(ctx, [front[i - 1], front[i]], FLAME, 2.8);
      }
    }
  }
  ctx.restore();
}

function fractional(value) { return value - Math.floor(value); }

export function drawFuelFilm(ctx, layout, crown, sample) {
  const { left, right, width, roof } = layout;
  const center = (left + right) / 2;
  const wet = -Math.expm1(-sample.wallFilm / 9e-6);
  const tip = clamp(sample.plugFilm / PLUG_FOULING_MASS, 0, 1);
  ctx.save();
  path(ctx, [...roof, [right, crown], [left, crown]]);
  ctx.closePath();
  ctx.clip();
  if (wet > 0.015) {
    ctx.globalAlpha = Math.min(1, wet * 1.8);
    for (const x of [left + 2, right - 2]) {
      line(ctx, [[x, crown - 1], [x, crown - (crown - roof[0][1]) * wet * 0.78]], '#93c4ff', 1 + wet * 2.8);
    }
    for (const offset of [-0.31, 0.20, 0.38]) {
      const x = center + width * offset;
      const reach = 2 + wet * width * 0.07;
      polygon(ctx, [[x - reach, crown], [x - reach / 3, crown - 1 - wet * 2.2], [x + reach, crown]], '#a2cdff');
    }
  }
  if (tip > 0.025 || sample.plugFouled) {
    ctx.globalAlpha = 1;
    const y = roof[2][1] + 2;
    if (sample.plugFouled) circle(ctx, center, y, 4.5, '#394248');
    if (tip > 0.025) {
      ctx.globalAlpha = Math.min(1, 0.25 + 2 * tip);
      polygon(ctx, [[center - 3, y], [center + 3, y], [center + 2, y + 3 + tip * 3], [center, y + 5 + tip * 4], [center - 2, y + 3]], '#93c4ff');
    }
  }
  ctx.restore();
}

export function drawPortFlame(ctx, points, inner, outer, lip, inlet) {
  for (const [intensity, section] of [[inner, points.slice(1)], [outer, points.slice(0, 2)]]) {
    if (intensity > 0.025) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, intensity * 1.4);
      line(ctx, section, '#ff962e', 2 + 5 * intensity);
      ctx.restore();
    }
  }
  if (lip < 0.025) return;
  const [x, y] = points[0];
  const dir = inlet ? -1 : 1;
  const length = dir * (4 + 39 * Math.sqrt(lip));
  ctx.save();
  ctx.globalAlpha = Math.min(1, 1.8 * Math.sqrt(lip));
  const w = 2 + 5 * lip;
  polygon(ctx, [[x, y - w], [x + 0.44 * length, y - w * 0.6], [x + 0.37 * length, y - w * 1.3],
    [x + length, y - w * 0.2], [x + 0.72 * length, y + w * 0.3], [x + 0.83 * length, y + w * 0.65],
    [x + 0.27 * length, y + w * 0.7], [x, y + w]], '#ff922e');
  polygon(ctx, [[x, y - w * 0.55], [x + length * 0.68, y], [x, y + w * 0.6]], '#fff1aa');
  ctx.restore();
}

// The path runs from the outer lip to the valve. Signed integrated mass flow
// determines travel, so the tracers also reverse during valve overlap.
export function drawPort(ctx, points, sample, inlet, moving) {
  const flow = moving ? (inlet ? sample.intakeFlow : sample.exhaustFlow) : 0;
  const products = inlet ? sample.intakeProducts : sample.exhaustProducts;
  const raw = inlet ? sample.intakeRaw : sample.exhaustRaw;
  const outletProducts = inlet ? products : sample.runnerProducts;
  const outletRaw = inlet ? raw : sample.runnerRaw;
  const middleProducts = inlet ? products : sample.headerProducts;
  const middleRaw = inlet ? raw : sample.headerRaw;
  line(ctx, points, '#879788', 21);
  line(ctx, points, gasColor(products, raw), 17);
  line(ctx, points.slice(1, 3), gasColor(middleProducts, middleRaw), 17);
  line(ctx, points.slice(0, 2), gasColor(outletProducts, outletRaw), 17);
  if (Math.abs(flow) < 0.00003) return;
  const lengths = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]));
  const total = lengths.reduce((a, b) => a + b, 0);
  const travel = inlet ? sample.intakeTravel : -sample.exhaustTravel;
  const count = clamp(Math.ceil(2 + Math.sqrt(Math.abs(flow) * 1700)), 3, 13);
  for (let i = 0; i < count; i++) {
    let distance = total * fractional(travel + i / count);
    for (let j = 0; j < lengths.length; j++) {
      if (distance > lengths[j]) { distance -= lengths[j]; continue; }
      const [x0, y0] = points[j];
      const u = distance / lengths[j];
      const x = x0 + u * (points[j + 1][0] - x0);
      const y = y0 + u * (points[j + 1][1] - y0) + (i % 3 - 1) * 2.2;
      const localProducts = j === 0 ? outletProducts : j === 1 ? middleProducts : products;
      const localRaw = j === 0 ? outletRaw : j === 1 ? middleRaw : raw;
      if (fractional(i * 0.618 + 0.25) < localProducts) {
        line(ctx, [[x - 2.2, y + 0.5], [x + 2.2, y - 0.5]], gasColor(1, 0, true), 1.7);
      } else {
        circle(ctx, x, y, 1.9, gasColor(0, localRaw / Math.max(0.0001, 1 - localProducts), true));
      }
      break;
    }
  }
  if (inlet || flow <= 0) return;
  const [lipX, lipY] = points[0];
  const reach = 6 + 34 * clamp(Math.sqrt(flow / 0.075), 0, 1);
  for (let i = 0; i < 12; i++) {
    const distance = fractional(sample.exhaustTravel + i * 0.618);
    const x = lipX + 6 + distance * reach;
    const y = lipY + Math.sin(i * 19.3) * (3 + distance * 10);
    const product = fractional(i * 0.414 + 0.06) < outletProducts;
    ctx.globalAlpha = 1 - 0.64 * distance;
    if (product) line(ctx, [[x - 2, y], [x + 2, y - 0.5]], gasColor(1, 0, true), 1.8);
    else circle(ctx, x, y, 1.9, gasColor(0, outletRaw / Math.max(0.0001, 1 - outletProducts), true));
  }
  ctx.globalAlpha = 1;
}
