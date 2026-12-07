const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

export function prepare(canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return null;
  const density = Math.min(window.devicePixelRatio || 1, 2);
  const pixelsWide = Math.round(width * density);
  const pixelsHigh = Math.round(height * density);
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(density, 0, 0, density, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

export function path(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
}

export function polygon(ctx, points, fill, stroke, weight = 1) {
  path(ctx, points);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = weight;
    ctx.stroke();
  }
}

export function line(ctx, points, color, weight = 1) {
  path(ctx, points);
  ctx.strokeStyle = color;
  ctx.lineWidth = weight;
  ctx.stroke();
}

export function circle(ctx, x, y, radius, fill, stroke, weight = 1) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = weight;
    ctx.stroke();
  }
}

export function label(ctx, value, x, y, color = '#c9d6ce', align = 'left', size = 12) {
  ctx.font = `500 ${size}px ${MONO}`;
  ctx.textAlign = align;
  ctx.fillStyle = color;
  ctx.fillText(value, x, y);
}

function niceCeiling(value) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(0.01, value)));
  const normalized = value / magnitude;
  const ceiling = [1, 2, 2.5, 4, 5, 8, 10].find((candidate) => candidate >= normalized) ?? 10;
  return ceiling * magnitude;
}

// Each pressure point comes from a completed cycle. Group means and peaks
// retain the distinction between stored fuel and fuel that actually ignited.
export function drawCombustionCurve(canvas, bench, exhaust) {
  const viewport = prepare(canvas);
  if (!viewport) return;
  const { ctx, width, height } = viewport;
  const points = exhaust ? [...bench.exhaustCurve.values()].sort((a, b) => a.x - b.x) : bench.lastAutoCycle?.points ?? [];
  const left = 39, right = width - 14, top = 14, bottom = height - 31;
  const maximumX = exhaust ? niceCeiling(Math.max(0.25, ...points.map(p => p.x))) : 720;
  const maximumY = niceCeiling(Math.max(exhaust ? 0.1 : 1, ...points.map(p => exhaust ? p.peak : p.y)));
  const x = value => left + value / maximumX * (right - left);
  const y = value => bottom - value / maximumY * (bottom - top);
  const axis = '#526457';
  for (let i = 0; i <= 4; i++) {
    const xi = maximumX * i / 4;
    line(ctx, [[x(xi), top], [x(xi), bottom]], '#e4e9e1');
    label(ctx, String(Number(xi.toPrecision(3))), x(xi), bottom + 12, axis, 'center', 9);
  }
  for (let i = 0; i <= 2; i++) {
    const yi = maximumY * i / 2;
    line(ctx, [[left, y(yi)], [right, y(yi)]], '#dce4d9');
    label(ctx, String(Number(yi.toPrecision(3))), left - 4, y(yi) + 3, axis, 'right', 9);
  }
  label(ctx, exhaust ? 'Δp · kPa' : 'Heat release · kW', left, 10, axis, 'left', 9);
  label(ctx, exhaust ? 'Peak unburned fuel in pipe · mg' : 'Crank angle · °CA', (left + right) / 2, height - 3, axis, 'center', 10);
  if (!points.length) {
    label(ctx, exhaust ? 'Waiting for a complete cycle' : 'Waiting for autoignition', (left + right) / 2, (top + bottom) / 2, axis, 'center', 10);
    return;
  }
  for (const [key, color] of exhaust ? [['peak', '#a65b30'], ['y', '#22785f']] : [['y', '#a65b30']]) {
    const trace = points.map(p => [x(p.x), y(p[key])]);
    line(ctx, trace, color, 1.6);
    if (exhaust) for (const point of trace) circle(ctx, ...point, 1.8, color);
  }
}

export function drawTimeTrace(canvas, trace, time, thermal) {
  const viewport = prepare(canvas);
  if (!viewport) return;
  const { ctx, width, height } = viewport;
  const left = 35, right = width - 10, top = 14, bottom = height - 23;
  const series = thermal ? [['coolant','#4780ad'],['block','#277758'],['head','#a6553f'],['piston','#b47921']] : [['rpm','#95611f']];
  const values = trace.flatMap(row => series.map(([key]) => row[key]));
  const min = Math.min(0, Math.floor(Math.min(...values) / 20) * 20);
  const max = niceCeiling(Math.max(thermal ? 100 : 500, ...values) * 1.04);
  const windowSize = thermal ? 120 : 6;
  const start = time - windowSize;
  const x = t => left + (t - start) / windowSize * (right - left);
  const y = value => bottom - (value - min) / (max - min) * (bottom - top);
  for (let i = 0; i <= 2; i++) {
    const value = min + i * (max - min) / 2;
    line(ctx, [[left, y(value)], [right, y(value)]], '#dce4d9');
    label(ctx, String(Math.round(value)), left - 3, y(value) + 3, '#526457', 'right', 9);
  }
  for (let i = 0; i <= 3; i++) {
    const t = start + i * windowSize / 3;
    line(ctx, [[x(t), top], [x(t), bottom]], '#e4e9e1');
    label(ctx, (t - time).toFixed(0) + ' s', x(t), bottom + 14, '#526457', i === 3 ? 'right' : 'center', 9);
  }
  const visible = trace.filter(p => p.time >= start);
  for (const [key, color] of series) {
    const data = visible.map(p => [x(p.time), y(p[key])]);
    if (data.length) {
      line(ctx, data, color, 1.6);
      circle(ctx, ...data.at(-1), 2.3, color);
    }
  }
}

export function drawPressurePlot(canvas, cycle, sample, mode) {
  const viewport = prepare(canvas);
  if (!viewport) return;
  const { ctx, width, height } = viewport;
  const plot = { left: 49, right: width - 18, top: 16, bottom: height - 42 };
  const isVolume = mode === 'volume';
  const isBurn = mode === 'burn';
  const isTorque = mode === 'torque';
  const xMax = isVolume ? niceCeiling((cycle.geometry.clearance + cycle.geometry.swept) * 1e6) : 720;
  const xTicks = isVolume ? 5 : 4;
  const torques = isTorque ? cycle.samples.map(p => p.gasTorque) : [];
  const yMin = isTorque ? -niceCeiling(Math.max(1, -Math.min(...torques)) * 1.03) : 0;
  const yMax = isTorque ? niceCeiling(Math.max(1, ...torques) * 1.03) : isBurn ? 100 : niceCeiling(cycle.peakPressure / 1e5 * 1.08);
  const projectX = (value) => plot.left + value / xMax * (plot.right - plot.left);
  const projectY = (value) => plot.bottom - (value - yMin) / (yMax - yMin) * (plot.bottom - plot.top);
  const axisColor = '#617068';
  const gridColor = '#e2e7dc';
  const traceColor = isBurn ? '#ab592f' : '#22785f';

  for (let index = 0; index <= xTicks; index += 1) {
    const value = index * xMax / xTicks;
    const x = projectX(value);
    line(ctx, [[x, plot.top], [x, plot.bottom]], gridColor);
    label(ctx, String(Number(value.toFixed(1))), x, plot.bottom + 17, axisColor, 'center', 10);
  }
  for (let index = 0; index <= 4; index += 1) {
    const value = yMin + index * (yMax - yMin) / 4;
    const y = projectY(value);
    line(ctx, [[plot.left, y], [plot.right, y]], gridColor);
    label(ctx, String(Number(value.toFixed(1))), plot.left - 7, y + 3, axisColor, 'right', 10);
  }
  label(ctx, isTorque ? 'N·m' : isBurn ? '% burned' : 'bar(a)', plot.left, 10, axisColor, 'left', 10);
  label(ctx, isVolume ? 'Cylinder volume · cm³' : 'Crank angle · °CA', (plot.left + plot.right) / 2, height - 7, axisColor, 'center', 11);

  const xFor = (point) => projectX(isVolume ? point.volume * 1e6 : point.angle);
  const yFor = (point) => projectY(isTorque ? point.gasTorque : isBurn ? point.burned * 100 : point.pressure / 1e5);
  const trace = cycle.samples.map((point) => [xFor(point), yFor(point)]);
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.left - 1, plot.top, plot.right - plot.left + 2, plot.bottom - plot.top + 1);
  ctx.clip();
  if (isVolume) {
    polygon(ctx, trace, '#22785f16');
  } else {
    const baseline = projectY(0);
    polygon(ctx, [[plot.left, baseline], ...trace, [plot.right, baseline]], isBurn ? '#ab592f19' : '#22785f16');
    if (isTorque) line(ctx, [[plot.left, baseline], [plot.right, baseline]], axisColor);
  }
  line(ctx, trace, traceColor, 2);
  circle(ctx, xFor(sample), yFor(sample), 4.5, '#d98d22', '#fffdf8', 1.5);
  ctx.restore();
}
