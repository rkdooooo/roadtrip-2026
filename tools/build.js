// 预先算好路线和车程，生成 generated.js；网页打开后不再请求任何接口。
// 用法：node tools/build.js（改了 trip-data.js 里的站点或景点后重新运行）
// 数据来源：OSRM 公共路网（OpenStreetMap），免费；长途时间 ×1.15，城市里 ×1.3。
const fs = require('fs'), path = require('path'), vm = require('vm');
const dir = path.join(__dirname, '..');
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(dir, 'trip-data.js'), 'utf8'), ctx);
vm.runInNewContext(fs.readFileSync(path.join(dir, 'schedule.js'), 'utf8'), ctx);
const {TRIP, SCHEDULE, PLAN_B} = ctx.window;
const LONG_PACE = 1.15, CITY_PACE = 1.3, OSRM = 'https://router.project-osrm.org';

// ---- GCJ-02 <-> WGS-84 ----
const PI = Math.PI, A = 6378245.0, EE = 0.00669342162296594323;
function tLat(x, y) { let r = -100 + 2 * x + 3 * y + .2 * y * y + .1 * x * y + .2 * Math.sqrt(Math.abs(x)); r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3; r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3; r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3; return r; }
function tLng(x, y) { let r = 300 + x + 2 * y + .1 * x * x + .1 * x * y + .1 * Math.sqrt(Math.abs(x)); r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3; r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3; r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3; return r; }
function delta(lng, lat) { let dLat = tLat(lng - 105, lat - 35), dLng = tLng(lng - 105, lat - 35); const rad = lat / 180 * PI; let m = Math.sin(rad); m = 1 - EE * m * m; const s = Math.sqrt(m); dLat = dLat * 180 / ((A * (1 - EE)) / (m * s) * PI); dLng = dLng * 180 / (A / s * Math.cos(rad) * PI); return [dLng, dLat]; }
const wgs2gcj = ([lng, lat]) => { const [a, b] = delta(lng, lat); return [lng + a, lat + b]; };
const gcj2wgs = ([lng, lat]) => { const [a, b] = delta(lng, lat); return [lng - a, lat - b]; };
const r5 = n => Math.round(n * 1e5) / 1e5;

// 道格拉斯-普克抽稀，控制文件大小（约 50 m 精度）
function simplify(pts, eps = 0.0005) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let max = 0, idx = -1;
    const [x1, y1] = pts[a], [x2, y2] = pts[b], dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / L; if (d > max) { max = d; idx = i; } }
    if (max > eps) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url) { for (let i = 0; i < 3; i++) { try { const j = await (await fetch(url)).json(); if (j.code === 'Ok') return j; } catch (e) {} await sleep(1500); } throw new Error('OSRM 失败：' + url); }

const responses = new Map();
async function routeData(url) {
  if(!responses.has(url)) responses.set(url, await get(url));
  return responses.get(url);
}

async function build(stops, schedule) {
  const legs = {}, dist = {};
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1], b = stops[i];
    if (a.type === 'ferry' && b.type === 'ferry') { // 过海：画直线，不走路网
      legs[b.id] = { km: b.drive.km, h: b.drive.h, ferry: true, path: [a.lnglat, b.lnglat] };
      continue;
    }
    const p = [a.lnglat, ...((b.drive && b.drive.waypoints) || []), b.lnglat].map(gcj2wgs)  // waypoints：强制途经点（如深中通道）
   .map(q => q.map(r5).join(',')).join(';');
    const j = await routeData(`${OSRM}/route/v1/driving/${p}?overview=full&geometries=geojson`);
    const r = j.routes[0];
    const path = simplify(r.geometry.coordinates.map(wgs2gcj)).map(q => q.map(r5));
    legs[b.id] = { km: Math.round(r.distance / 1000), h: Math.round(r.duration * LONG_PACE / 360) / 10, path };
    console.log(`→ ${b.city.padEnd(8, '　')} ${String(legs[b.id].km).padStart(4)} km  ${legs[b.id].h} h  (${path.length} 点)`);
    await sleep(400);
  }
  for (const s of stops) {
    if (!s.spots || !s.spots.length) continue;
    const pts = [s.lnglat, ...s.spots.map(p => p.lnglat)].map(gcj2wgs).map(q => q.map(r5).join(','));
    const j = await routeData(`${OSRM}/table/v1/driving/${pts.join(';')}?sources=0&annotations=duration,distance`);
    dist[s.id] = s.spots.map((p, i) => p.d ? { km: p.d.km, min: p.d.min, est: true }
      : { km: Math.round(j.distances[0][i + 1] / 100) / 10, min: Math.max(5, Math.round(j.durations[0][i + 1] * CITY_PACE / 300) * 5) });
    await sleep(400);
  }
  // ---- 日程：解析每项的位置，计算相邻两个地点之间的车程 ----
  const stopById = Object.fromEntries(stops.map(x => [x.id, x]));
  function resolve(day, it) {
    if (it.ll) return { ll: it.ll };
    if (it.base) return { ll: stopById[it.base].lnglat, ref: 'base:' + it.base };
    if (!it.s) return null;
    const pools = [stopById[it.city || day.at], ...stops];
    for (const st of pools) {
      const j = (st.spots || []).findIndex(p => p.name.startsWith(it.s) || p.name.includes(it.s));
      if (j >= 0) return { ll: st.spots[j].lnglat, ref: st.id + ':' + j };
    }
    throw new Error(`日程里找不到景点「${it.s}」（${day.d}）`);
  }
  const days = {}, memo = {};
  for (let di = 0; di < schedule.length; di++) {
    const day = schedule[di];
    const pos = day.items.map(it => resolve(day, it));
    // 早上从前一晚的住处出发、晚上回当晚的住处：没写出来的这两段也要算（下标 -1 = 出门，items.length = 回住处）
    const sleptAt = di ? schedule[di - 1].at : 'suzhou', firstLoc = pos.findIndex(p => p), lastLoc = pos.map(p => !!p).lastIndexOf(true);
    const extra = {};
    if (firstLoc >= 0 && !day.items[firstLoc].base) extra[-1] = { ll: stopById[sleptAt].lnglat, ref: 'base:' + sleptAt };
    if (lastLoc >= 0 && !day.items[lastLoc].base && stopById[day.at].type !== 'home') extra[day.items.length] = { ll: stopById[day.at].lnglat, ref: 'base:' + day.at };
    const P = i => pos[i] || extra[i];
    const located = [...(extra[-1] ? [-1] : []), ...pos.map((p, i) => p ? i : -1).filter(i => i >= 0), ...(extra[day.items.length] ? [day.items.length] : [])];
    const hops = [];
    for (let k = 1; k < located.length; k++) {
      const ia = located[k - 1], ib = located[k], A = P(ia).ll, B = P(ib).ll, via = (day.items[ib] && day.items[ib].via) || [];
      if (A[0] === B[0] && A[1] === B[1]) continue;
      const ferryHop = (day.items[ia] && day.items[ia].base === 'ferry') || (day.items[ib] && day.items[ib].ferry);
      if (ferryHop) { hops.push({ a: ia, b: ib, ferry: true, path: [A, B] }); continue; }
      const key = [A, ...via, B].join('|');
      if (!memo[key]) {
        const q = [A, ...via, B].map(gcj2wgs).map(x => x.map(r5).join(',')).join(';');
        const r = (await routeData(`${OSRM}/route/v1/driving/${q}?overview=full&geometries=geojson`)).routes[0];
        const km = r.distance / 1000;
        // 路网数据里少数桥隧（如平潭海峡公铁大桥）速度标得极低，长途平均低于 45 km/h 基本是数据错误，按 65 km/h 兜底
        let min = Math.max(5, Math.round(r.duration * (km > 60 ? LONG_PACE : CITY_PACE) / 300) * 5);
        if (km > 60 && km / (r.duration / 3600) < 45) min = Math.max(5, Math.round(km / 65 * 60 / 5) * 5);
        memo[key] = { km: km < 10 ? Math.round(km * 10) / 10 : Math.round(km), min,
          path: simplify(r.geometry.coordinates.map(wgs2gcj), 0.0008).map(x => x.map(r5)) };
        await sleep(350);
      }
      const isWalk = !!(day.items[ib] && day.items[ib].walk);
      hops.push({ a: ia, b: ib, ...memo[key], ...(isWalk ? { walk: true, min: Math.max(5, Math.round(memo[key].km / 4.5 * 60 / 5) * 5) } : {}) });
    }
    days[day.d] = { pos, hops, start: extra[-1] || null, end: extra[day.items.length] || null };
    const tot = hops.reduce((t, h) => t + (h.ferry ? 0 : h.min), 0);
    console.log(`${day.d}  ${hops.length} 段  开车约 ${Math.round(tot / 6) / 10} h`);
  }
  return {legs,dist,days};
}

(async () => {
  const a = await build(TRIP.stops,SCHEDULE);
  const b = await build(PLAN_B.stops,PLAN_B.schedule);
  // 两案共用相同的路网结果，仅存储 B 实际替换的部分。
  const delta = (base,variant) => Object.fromEntries(Object.entries(variant).filter(([id,value])=>JSON.stringify(base[id])!==JSON.stringify(value)));
  const planB = {legs:delta(a.legs,b.legs),dist:delta(a.dist,b.dist),days:delta(a.days,b.days)};
  const out = `// 自动生成，勿手改：node tools/build.js（${new Date().toISOString().slice(0, 10)}，OSRM 路网）\nwindow.GEN=${JSON.stringify({ ...a, planB })};\n`;
  fs.writeFileSync(path.join(dir, 'generated.js'), out);
  console.log(`\n写入 generated.js（${(out.length / 1024).toFixed(0)} KB）`);
})().catch(e => { console.error(e.message); process.exit(1); });
