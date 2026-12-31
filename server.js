const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

const rooms = {};

const BOMB_DEFS = {
  normal: { emoji: '💣', color: '', rad: 1, ticks: 8, hp: 1, brk: 1, stepAccel: true },
  target: { emoji: '🎯', color: '', rad: 2, sec: 12, hp: 2, brk: 4 },
  acidTarget: { emoji: '🎯', color: 'green', rad: 2, sec: 12, hp: 2, brk: 4, zone: 'acid', zoneSec: 26 },
  skull: { emoji: '💀', color: '', rad: 2, ticks: 6, slow2x: true, hp: 999, brk: 0, darkPurple: true },
  duck: { emoji: '🦆', color: '', rad: 1, touchBoom: true, hp: 1, brk: 1 },
  rugby: { emoji: '🏈', color: '', rad: 1, ticks: 8, kick: 4, hp: 1, brk: 1, stepAccel: true },
  soccer: { emoji: '⚽', color: '', rad: 1, ticks: 8, kick: 6, hp: 1, brk: 1, stepAccel: true },
  ice: { emoji: '❄️', color: '', rad: 1, ticks: 8, hp: 0, brk: 0, freeze: 6, stepAccel: true },
  purple: { emoji: '🟣', color: '', rad: 1, ticks: 8, hp: 0, brk: 0, zone: 'poison', zoneSec: 13, stepAccel: true },
  shock: { emoji: '⚡', color: '', rad: 1, ticks: 8, hp: 0, brk: 0, stun: 2, zone: 'spark', zoneSec: 12, stepAccel: true },
  fire: { emoji: '🔥', color: '', rad: 1, ticks: 8, hp: 0, brk: 0, stun: 2, zone: 'spark', zoneSec: 24, stepAccel: true },
  coffin: { emoji: '⚰️', color: '', rad: 1, ticks: 8, hp: 1, brk: 1, spawnZombie: 'normal', stepAccel: true },
  coffinPurple: { emoji: '⚰️', color: 'purple', rad: 1, ticks: 8, hp: 1, brk: 1, spawnZombie: 'purple', stepAccel: true },
  coffinYellow: { emoji: '⚰️', color: 'yellow', rad: 1, ticks: 8, hp: 1, brk: 1, spawnZombie: 'yellow', stepAccel: true },
  coffinBlue: { emoji: '⚰️', color: 'blue', rad: 1, ticks: 8, hp: 1, brk: 1, spawnZombie: 'blue', stepAccel: true },
  coffinRed: { emoji: '⚰️', color: 'red', rad: 1, ticks: 8, hp: 1, brk: 1, spawnZombie: 'red', stepAccel: true }
};

function createRoomState(code, hostId) {
  return {
    code, hostId, status: 'lobby',
    settings: { cols: 6, rows: 6, brickHp: 10, accelMs: 60, bombIntervalMs: 2500, itemIntervalMs: 5000, teamMode: false },
    players: {}, grid: [], bombs: [], zombies: [], items: [], booms: [], winner: null
  };
}
function initGrid(r) {
  r.grid = [];
  for (let y = 0; y < r.settings.rows; y++) {
    const row = [];
    for (let x = 0; x < r.settings.cols; x++) {
      row.push({ isLight: (x + y) % 2 === 0, hp: r.settings.brickHp, maxHp: r.settings.brickHp, zone: null, zoneUntil: 0, darkPurple: false });
    }
    r.grid.push(row);
  }
}

function spawnBomb(r) {
  const keys = Object.keys(BOMB_DEFS);
  const type = keys[Math.floor(Math.random() * keys.length)];
  const def = BOMB_DEFS[type];
  const x = Math.floor(Math.random() * r.settings.cols);
  const y = Math.floor(Math.random() * r.settings.rows);
  const now = Date.now();
  const baseInterval = def.slow2x ? 1400 : 700;
  r.bombs.push({
    id: Math.random().toString(36).slice(2), type, x, y,
    ticksLeft: def.ticks || 0, interval: baseInterval,
    nextTick: def.kick ? 0 : now + baseInterval,
    boomAt: def.sec ? now + def.sec * 1000 : 0,
    active: !def.kick && !def.touchBoom, flashUntil: 0
  });
}

function spawnItem(r) {
  const roll = Math.random();
  const type = roll < 0.12 ? 'maxHp' : roll < 0.65 ? 'pizza' : 'shield';
  const emoji = type === 'maxHp' ? '♥️' : type === 'pizza' ? '🍕' : '🛡️';
  r.items.push({ id: Math.random().toString(36).slice(2), type, emoji, x: Math.floor(Math.random() * r.settings.cols), y: Math.floor(Math.random() * r.settings.rows) });
}

function detonateBomb(r, b) {
  const def = BOMB_DEFS[b.type];
  const now = Date.now();
  for (let dy = -def.rad; dy <= def.rad; dy++) {
    for (let dx = -def.rad; dx <= def.rad; dx++) {
      const cx = b.x + dx, cy = b.y + dy;
      if (cx < 0 || cx >= r.settings.cols || cy < 0 || cy >= r.settings.rows) continue;
      const cell = r.grid[cy][cx];
      r.booms.push({ x: cx, y: cy, until: now + 2000 });
      if (def.brk > 0) cell.hp = Math.max(0, cell.hp - def.brk);
      if (def.zone) { cell.zone = def.zone; cell.zoneUntil = now + def.zoneSec * 1000; }

      for (const p of Object.values(r.players)) {
        if (!p.alive || p.x !== cx || p.y !== cy) continue;
        if (def.freeze) p.frozenUntil = Math.max(p.frozenUntil, now + def.freeze * 1000);
        if (def.stun) p.stunUntil = Math.max(p.stunUntil, now + def.stun * 1000);
        if (def.hp > 0 && (now > p.shieldUntil || b.type === 'skull')) {
          p.hp = Math.max(0, p.hp - def.hp);
          if (p.hp === 0) p.alive = false;
        }
      }
    }
  }
  if (def.spawnZombie) {
    r.zombies.push({ id: Math.random().toString(36).slice(2), kind: def.spawnZombie, x: b.x, y: b.y, nextMove: now + 2000 });
  }
}

function kickBall(r, b, dx, dy, steps) {
  let cx = b.x, cy = b.y, vx = dx || 1, vy = dy || 0;
  for (let i = 0; i < steps; i++) {
    if (cx + vx < 0 || cx + vx >= r.settings.cols) vx = -vx;
    if (cy + vy < 0 || cy + vy >= r.settings.rows) vy = -vy;
    cx = Math.max(0, Math.min(r.settings.cols - 1, cx + vx));
    cy = Math.max(0, Math.min(r.settings.rows - 1, cy + vy));
  }
  b.x = cx; b.y = cy;
  if (!b.active) { b.active = true; b.nextTick = Date.now() + b.interval; }
}
setInterval(() => {
  const now = Date.now();
  for (const r of Object.values(rooms)) {
    if (r.status !== 'playing') continue;

    if (now >= r.nextBombAt) { spawnBomb(r); r.nextBombAt = now + r.settings.bombIntervalMs; }
    if (now >= r.nextItemAt) { spawnItem(r); r.nextItemAt = now + r.settings.itemIntervalMs; }

    r.booms = r.booms.filter(bm => bm.until > now);
    for (let y = 0; y < r.settings.rows; y++) {
      for (let x = 0; x < r.settings.cols; x++) {
        const c = r.grid[y][x];
        if (c.zone && c.zoneUntil <= now) c.zone = null;
        c.darkPurple = false;
      }
    }

    const nextBombs = [];
    for (const b of r.bombs) {
      const def = BOMB_DEFS[b.type];
      if (def.darkPurple) {
        for (let dy = -def.rad; dy <= def.rad; dy++)
          for (let dx = -def.rad; dx <= def.rad; dx++)
            if (r.grid[b.y + dy]?.[b.x + dx]) r.grid[b.y + dy][b.x + dx].darkPurple = true;
      }
      if (b.boomAt && now >= b.boomAt) { detonateBomb(r, b); continue; }
      if (b.active && b.nextTick && now >= b.nextTick) {
        b.ticksLeft -= 1;
        b.flashUntil = now + 180;
        if (b.ticksLeft <= 0) { detonateBomb(r, b); continue; }
        if (def.stepAccel) b.interval = Math.max(120, b.interval - r.settings.accelMs);
        b.nextTick = now + b.interval;
      }
      nextBombs.push(b);
    }
    r.bombs = nextBombs;

    const nextZombies = [];
    for (const z of r.zombies) {
      if (now >= z.nextMove) {
        z.nextMove = now + 2000;
        const alive = Object.values(r.players).filter(p => p.alive);
        if (alive.length) {
          alive.sort((a, b) => (Math.abs(a.x - z.x) + Math.abs(a.y - z.y)) - (Math.abs(b.x - z.x) + Math.abs(b.y - z.y)));
          const t = alive[0];
          z.x += Math.sign(t.x - z.x);
          z.y += Math.sign(t.y - z.y);
        }
      }
      const hit = Object.values(r.players).find(p => p.alive && p.x === z.x && p.y === z.y);
      if (hit) {
        const zBombMap = { normal: 'normal', purple: 'purple', yellow: 'shock', blue: 'ice', red: 'fire' };
        detonateBomb(r, { type: zBombMap[z.kind] || 'normal', x: z.x, y: z.y });
      } else nextZombies.push(z);
    }
    r.zombies = nextZombies;

    for (const p of Object.values(r.players)) {
      if (!p.alive) continue;
      const cell = r.grid[p.y][p.x];
      if (cell.hp === 0 && now >= p.nextHazardDmg) {
        p.nextHazardDmg = now + 1000;
        if (now > p.shieldUntil) { p.hp--; if (p.hp <= 0) p.alive = false; }
      } else if (cell.zone && now >= p.nextHazardDmg) {
        const cd = cell.zone === 'acid' ? 2000 : cell.zone === 'poison' ? 4000 : 6000;
        p.nextHazardDmg = now + cd;
        if (now > p.shieldUntil) { p.hp--; if (p.hp <= 0) p.alive = false; }
      }
    }

    const alivePlayers = Object.values(r.players).filter(p => p.alive);
    const totalPlayers = Object.keys(r.players).length;
    if (totalPlayers > 1) {
      if (r.settings.teamMode) {
        const teams = new Set(alivePlayers.map(p => p.team));
        if (teams.size <= 1) { r.status = 'ended'; r.winner = alivePlayers[0] ? `Команда ${alivePlayers[0].team}` : 'Ничья'; }
      } else if (alivePlayers.length <= 1) {
        r.status = 'ended'; r.winner = alivePlayers[0] ? alivePlayers[0].name : 'Ничья';
      }
    } else if (totalPlayers === 1 && alivePlayers.length === 0) {
      r.status = 'ended'; r.winner = 'Вы проиграли';
    }

    io.to(r.code).emit('state', r);
  }
}, 100);

io.on('connection', (socket) => {
  socket.on('joinRoom', ({ code, name, avatar, team }) => {
    code = (code || 'SBS1').toUpperCase().trim();
    if (!rooms[code]) rooms[code] = createRoomState(code, socket.id);
    const r = rooms[code];
    socket.join(code);
    socket.roomCode = code;
    r.players[socket.id] = {
      id: socket.id, name: name || 'Игрок', avatar: avatar || '', team: team || 'Красные',
      x: 0, y: 0, hp: 3, maxHp: 3, alive: true, nextMoveAt: 0, frozenUntil: 0, stunUntil: 0, shieldUntil: 0, nextHazardDmg: 0
    };
    io.to(code).emit('state', r);
  });

  socket.on('updateSettings', (settings) => {
    const r = rooms[socket.roomCode];
    if (r && r.hostId === socket.id && r.status === 'lobby') {
      Object.assign(r.settings, settings);
      io.to(r.code).emit('state', r);
    }
  });

  socket.on('startMatch', () => {
    const r = rooms[socket.roomCode];
    if (!r || r.hostId !== socket.id) return;
    initGrid(r);
    r.bombs = []; r.zombies = []; r.items = []; r.booms = []; r.winner = null;
    r.status = 'playing';
    const now = Date.now();
    r.nextBombAt = now + 1000;
    r.nextItemAt = now + r.settings.itemIntervalMs;
    for (const p of Object.values(r.players)) {
      p.x = Math.floor(Math.random() * r.settings.cols);
      p.y = Math.floor(Math.random() * r.settings.rows);
      p.hp = 3; p.maxHp = 3; p.alive = true; p.frozenUntil = 0; p.stunUntil = 0; p.shieldUntil = 0;
    }
    io.to(r.code).emit('state', r);
  });

  socket.on('move', ({ nx, ny }) => {
    const r = rooms[socket.roomCode];
    const p = r?.players[socket.id];
    const now = Date.now();
    if (!r || r.status !== 'playing' || !p || !p.alive) return;
    if (now < p.nextMoveAt || now < p.frozenUntil || now < p.stunUntil) return;
    const dx = nx - p.x, dy = ny - p.y;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || (dx === 0 && dy === 0)) return;
    if (nx < 0 || nx >= r.settings.cols || ny < 0 || ny >= r.settings.rows) return;

    p.x = nx; p.y = ny; p.nextMoveAt = now + 1000;

    const itemIdx = r.items.findIndex(it => it.x === nx && it.y === ny);
    if (itemIdx !== -1) {
      const it = r.items.splice(itemIdx, 1)[0];
      if (it.type === 'maxHp') { p.maxHp++; p.hp++; }
      if (it.type === 'pizza') p.hp = Math.min(p.maxHp, p.hp + 1);
      if (it.type === 'shield') p.shieldUntil = now + 12000;
    }

    for (let i = r.bombs.length - 1; i >= 0; i--) {
      const b = r.bombs[i];
      if (b.x !== nx || b.y !== ny) continue;
      const def = BOMB_DEFS[b.type];
      if (def.touchBoom) { r.bombs.splice(i, 1); detonateBomb(r, b); }
      else if (def.kick) kickBall(r, b, dx, dy, def.kick);
    }
    io.to(r.code).emit('state', r);
  });

  socket.on('disconnect', () => {
    const r = rooms[socket.roomCode];
    if (!r) return;
    delete r.players[socket.id];
    if (Object.keys(r.players).length === 0) delete rooms[socket.roomCode];
    else {
      if (r.hostId === socket.id) r.hostId = Object.keys(r.players)[0];
      io.to(r.code).emit('state', r);
    }
  });
});

server.listen(process.env.PORT || 3000, () => console.log('SBS Party server running'));
