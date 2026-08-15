'use strict';

// Harmony Meet - sinyallesme sunucusu (Express + Socket.IO)

// .env dosyasindaki degerleri (PORT, TURN_URL, TURN_USER, TURN_PASS) yukler
require('dotenv').config();

const fs = require('fs');
const path = require('path');
const http = require('http');

const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const app = express();

// CORS acik - farkli aglardan/originlerden erisim icin
app.use(cors());
app.use(express.json());

// public klasoru statik servis edilir
app.use(express.static('public'));

// Profil fotograflarinin durdugu klasor yoksa olusturulur
if (!fs.existsSync('uploads')) {
  fs.mkdirSync('uploads', { recursive: true });
}

// Yuklenen profil fotograflari /uploads/<dosya> adresinden servis edilir
app.use('/uploads', express.static('uploads'));

// Kimlik dogrulama uclari (/api/kayit, /api/giris, /api/ben, /api/profil).
// auth.js baska bir ajanda yaziliyor; henuz yoksa sunucu yine de ayaga kalksin.
try {
  app.use('/api', require('./auth'));
} catch (hata) {
  console.warn('auth.js yuklenemedi, kimlik dogrulama uclari devre disi:', hata.message);
}

// Oda basina izin verilen en fazla katilimci
const MAX_USERS_PER_ROOM = 8;

// Odalar bellekte tutulur: roomId -> Map(socketId -> { id, name, avatarUrl, cam, mic })
const rooms = new Map();

// Kullanici adi: en fazla 40 karakter
function sanitizeUserName(value) {
  const name = String(value || '').trim();
  if (!name) return 'Misafir';
  return name.slice(0, 40);
}

// Avatar adresi: en fazla 500 karakter olmali ve ya http(s):// ile ya da
// sunucuya yuklenen fotograflarin durdugu /uploads/ yolu ile baslamali.
// Baska goreceli yollar ve icinde ".." gecen degerler reddedilir.
function sanitizeAvatarUrl(value) {
  const url = String(value || '').trim();
  if (!url) return '';
  if (url.length > 500) return '';
  if (url.includes('..')) return '';

  const disAdres = /^https?:\/\//i.test(url);
  const yuklenenDosya = /^\/uploads\/[^/\\]+$/.test(url);
  if (!disAdres && !yuklenenDosya) return '';

  return url;
}

// ICE sunucu listesini hazirlar (varsayilan STUN + opsiyonel TURN)
function buildIceServers() {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ];

  // TURN bilgileri ortam degiskenlerinde tanimliysa listeye eklenir
  const { TURN_URL, TURN_USER, TURN_PASS } = process.env;
  if (TURN_URL) {
    const turn = { urls: TURN_URL };
    if (TURN_USER) turn.username = TURN_USER;
    if (TURN_PASS) turn.credential = TURN_PASS;
    iceServers.push(turn);
  }

  return iceServers;
}

// Istemci WebRTC baglantisi icin ICE sunucularini buradan alir
app.get('/api/ice', (req, res) => {
  res.json({ iceServers: buildIceServers() });
});

const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

io.on('connection', (socket) => {
  // Bu soketin bagli oldugu oda ve kullanici adi
  let currentRoomId = null;
  let userName = null;

  // --- Odaya katilma ---
  socket.on('join-room', (payload = {}) => {
    const roomId = String(payload.roomId || '').trim().toLowerCase();
    const name = sanitizeUserName(payload.userName);
    const avatarUrl = sanitizeAvatarUrl(payload.avatarUrl);

    if (!roomId) {
      socket.emit('error-msg', { message: 'Oda kimligi gerekli.' });
      return;
    }

    // Ayni soket zaten bir odadaysa once oradan cikar
    if (currentRoomId) {
      removeFromRoom(socket, currentRoomId);
    }

    const room = rooms.get(roomId) || new Map();

    // Oda dolu mu kontrolu
    if (room.size >= MAX_USERS_PER_ROOM) {
      socket.emit('error-msg', {
        message: `Oda dolu (en fazla ${MAX_USERS_PER_ROOM} kisi).`
      });
      return;
    }

    // Katilmadan ONCE odadaki mevcut digerlerinin listesi alinir
    const existingUsers = Array.from(room.values()).map((u) => ({
      id: u.id,
      name: u.name,
      avatarUrl: u.avatarUrl,
      cam: u.cam,
      mic: u.mic
    }));

    // Yeni kullanici varsayilan olarak kamera ve mikrofon acik baslar
    room.set(socket.id, {
      id: socket.id,
      name,
      avatarUrl,
      cam: true,
      mic: true
    });
    rooms.set(roomId, room);

    currentRoomId = roomId;
    userName = name;
    socket.join(roomId);

    // Katilana ozel: odadaki mevcut digerleri
    socket.emit('room-users', existingUsers);

    // Digerlerine: yeni katilan
    socket.to(roomId).emit('user-joined', {
      id: socket.id,
      name,
      avatarUrl,
      cam: true,
      mic: true
    });
  });

  // --- Kamera / mikrofon durumu degisikligi ---
  socket.on('media-state', (payload = {}) => {
    if (!currentRoomId) return;

    const room = rooms.get(currentRoomId);
    const user = room && room.get(socket.id);
    if (!user) return;

    // Kayitli durum guncellenir
    user.cam = !!payload.cam;
    user.mic = !!payload.mic;

    // Odadaki digerlerine yayinlanir
    socket.to(currentRoomId).emit('media-state', {
      id: socket.id,
      cam: user.cam,
      mic: user.mic
    });
  });

  // --- WebRTC sinyal mesajlarini hedefe ilet ---
  socket.on('signal', (payload = {}) => {
    const { targetId, data } = payload;
    if (!targetId) return;

    io.to(targetId).emit('signal', { fromId: socket.id, data });
  });

  // --- Sohbet mesaji ---
  socket.on('chat-message', (payload = {}) => {
    if (!currentRoomId) return;

    const text = String(payload.text || '').trim();
    if (!text) return;

    // Mesaj gonderen dahil odadaki herkese iletilir
    io.to(currentRoomId).emit('chat-message', {
      id: socket.id,
      name: userName || 'Misafir',
      text,
      ts: Date.now()
    });
  });

  // --- Odadan ayrilma ---
  socket.on('leave-room', () => {
    if (!currentRoomId) return;
    removeFromRoom(socket, currentRoomId);
    currentRoomId = null;
  });

  // --- Baglanti kopmasi ---
  socket.on('disconnect', () => {
    if (!currentRoomId) return;
    removeFromRoom(socket, currentRoomId);
    currentRoomId = null;
  });
});

// Soketi odadan cikarir, digerlerine haber verir, oda bosalirsa siler
function removeFromRoom(socket, roomId) {
  const room = rooms.get(roomId);
  if (!room) return;

  room.delete(socket.id);
  socket.leave(roomId);
  socket.to(roomId).emit('user-left', { id: socket.id });

  // Oda bosaldiysa bellekten silinir
  if (room.size === 0) {
    rooms.delete(roomId);
  }
}

const PORT = process.env.PORT || 3000;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Harmony Meet calisiyor: http://localhost:${PORT}`);
});
