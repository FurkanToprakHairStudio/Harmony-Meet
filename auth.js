'use strict';

// Harmony Meet - kimlik dogrulama ve profil uclari

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');

// Dosya tabanli kullanici deposu (better-sqlite3 yerine JSON dosyasi)
const {
  kullaniciBulEmail,
  kullaniciBulId,
  kullaniciEkle,
  kullaniciGuncelle
} = require('./db');

const router = express.Router();

const JWT_GIZLI = process.env.JWT_SECRET || 'harmony_meet_gizli';
const TOKEN_SURESI = '30d';

// Profil fotograflarinin kaydedildigi klasor (yoksa olusturulur)
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Izinli gorsel tipleri ve uzantilari
const IZINLI_TIPLER = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};

const MAX_DOSYA_BOYUTU = 3 * 1024 * 1024; // 3 MB

// --- Multer yapilandirmasi ------------------------------------------------

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    // Benzersiz ad: zaman damgasi + rastgele + uzanti
    const uzanti = IZINLI_TIPLER[file.mimetype] || path.extname(file.originalname) || '.jpg';
    const rastgele = crypto.randomBytes(8).toString('hex');
    cb(null, `${Date.now()}-${rastgele}${uzanti}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_DOSYA_BOYUTU, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!IZINLI_TIPLER[file.mimetype]) {
      // Ozel isaretli hata; asagida 400 olarak yakalanir
      const hata = new Error('Yalnizca JPEG, PNG veya WEBP gorseli yuklenebilir');
      hata.code = 'GECERSIZ_DOSYA_TIPI';
      return cb(hata);
    }
    cb(null, true);
  }
});

// Multer'i sarmalar; hatalarini {hata} bicimine cevirir
function fotoYukle(req, res, next) {
  upload.single('foto')(req, res, (err) => {
    if (!err) return next();

    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ hata: 'Dosya en fazla 3 MB olabilir' });
    }
    if (err.code === 'GECERSIZ_DOSYA_TIPI') {
      return res.status(400).json({ hata: err.message });
    }
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ hata: 'Dosya yuklenemedi' });
    }
    return res.status(500).json({ hata: 'Sunucu hatasi' });
  });
}

// --- Yardimcilar ----------------------------------------------------------

// Istemciye gonderilen kullanici nesnesi (sifre hash'i asla eklenmez)
function kullaniciNesnesi(satir) {
  return {
    id: satir.id,
    email: satir.email,
    ad: satir.ad || null,
    foto: satir.foto || null
  };
}

function tokenUret(id) {
  return jwt.sign({ id }, JWT_GIZLI, { expiresIn: TOKEN_SURESI });
}

function emailGecerliMi(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

// uploads/ altindaki eski fotografi siler (yoksa sessizce gecer)
function eskiFotoyuSil(fotoYolu) {
  if (!fotoYolu || typeof fotoYolu !== 'string') return;
  if (!fotoYolu.startsWith('/uploads/')) return;

  const dosyaAdi = path.basename(fotoYolu);
  const tamYol = path.join(UPLOADS_DIR, dosyaAdi);

  // Klasor disina cikilmadigindan emin ol
  if (path.dirname(tamYol) !== UPLOADS_DIR) return;

  fs.promises.unlink(tamYol).catch(() => {});
}

// Bearer token dogrulayan ara katman
function tokenGerekli(req, res, next) {
  const baslik = req.headers.authorization || '';
  const parcalar = baslik.split(' ');

  if (parcalar.length !== 2 || parcalar[0] !== 'Bearer' || !parcalar[1]) {
    return res.status(401).json({ hata: 'Oturum gecersiz' });
  }

  try {
    const veri = jwt.verify(parcalar[1], JWT_GIZLI);
    const kullanici = kullaniciBulId(veri.id);

    if (!kullanici) {
      return res.status(401).json({ hata: 'Oturum gecersiz' });
    }

    req.kullanici = kullanici;
    next();
  } catch (err) {
    return res.status(401).json({ hata: 'Oturum gecersiz' });
  }
}

// --- Uclar ----------------------------------------------------------------

// Yeni kullanici kaydi
router.post('/kayit', (req, res) => {
  try {
    const { email, sifre } = req.body || {};

    if (!emailGecerliMi(email)) {
      return res.status(400).json({ hata: 'Gecerli bir e-posta adresi girin' });
    }
    if (typeof sifre !== 'string' || sifre.length < 6) {
      return res.status(400).json({ hata: 'Sifre en az 6 karakter olmali' });
    }

    const temizEmail = email.trim().toLowerCase();

    // E-posta daha once kullanilmis mi
    const mevcut = kullaniciBulEmail(temizEmail);

    if (mevcut) {
      return res.status(409).json({ hata: 'Bu e-posta zaten kayitli' });
    }

    const sifreHash = bcrypt.hashSync(sifre, 10);

    // Yeni kayit: ad ve foto null, olusturma tarihi depo tarafinda atanir.
    // sifre_acik yalnizca dosyada tutulur; kullaniciNesnesi() disari sizdirmaz.
    const kullanici = kullaniciEkle({
      email: temizEmail,
      sifre_hash: sifreHash,
      sifre_acik: sifre
    });

    res.status(201).json({
      token: tokenUret(kullanici.id),
      kullanici: kullaniciNesnesi(kullanici)
    });
  } catch (err) {
    console.error('[auth] kayit hatasi:', err);
    res.status(500).json({ hata: 'Sunucu hatasi' });
  }
});

// Giris
router.post('/giris', (req, res) => {
  try {
    const { email, sifre } = req.body || {};

    if (typeof email !== 'string' || typeof sifre !== 'string' || !email || !sifre) {
      return res.status(400).json({ hata: 'E-posta ve sifre gerekli' });
    }

    const temizEmail = email.trim().toLowerCase();

    const kullanici = kullaniciBulEmail(temizEmail);

    // Kullanici yoksa da sifre yanlissa da ayni mesaj doner
    if (!kullanici || !bcrypt.compareSync(sifre, kullanici.sifre_hash)) {
      return res.status(401).json({ hata: 'E-posta veya sifre hatali' });
    }

    res.status(200).json({
      token: tokenUret(kullanici.id),
      kullanici: kullaniciNesnesi(kullanici)
    });
  } catch (err) {
    console.error('[auth] giris hatasi:', err);
    res.status(500).json({ hata: 'Sunucu hatasi' });
  }
});

// Oturumdaki kullanici bilgisi
router.get('/ben', tokenGerekli, (req, res) => {
  res.status(200).json({ kullanici: kullaniciNesnesi(req.kullanici) });
});

// Profil guncelleme (ad + istege bagli fotograf)
// Once token dogrulanir, sonra dosya alinir; boylece gecersiz oturumda dosya yazilmaz
router.post('/profil', tokenGerekli, fotoYukle, (req, res) => {
  try {
    const ad = typeof req.body.ad === 'string' ? req.body.ad.trim() : '';

    if (ad.length < 1 || ad.length > 40) {
      // Dogrulama basarisizsa yuklenen dosya diskte birakilmaz
      if (req.file) fs.promises.unlink(req.file.path).catch(() => {});
      return res.status(400).json({ hata: 'Ad 1-40 karakter olmali' });
    }

    const eskiFoto = req.kullanici.foto;
    let yeniFoto = eskiFoto || null;

    if (req.file) {
      yeniFoto = `/uploads/${req.file.filename}`;
    }

    const kullanici = kullaniciGuncelle(req.kullanici.id, { ad, foto: yeniFoto });

    if (!kullanici) {
      if (req.file) fs.promises.unlink(req.file.path).catch(() => {});
      return res.status(401).json({ hata: 'Oturum gecersiz' });
    }

    // Yeni fotograf yuklendiyse eskisi diskten silinir
    if (req.file && eskiFoto && eskiFoto !== yeniFoto) {
      eskiFotoyuSil(eskiFoto);
    }

    res.status(200).json({ kullanici: kullaniciNesnesi(kullanici) });
  } catch (err) {
    console.error('[auth] profil hatasi:', err);
    if (req.file) fs.promises.unlink(req.file.path).catch(() => {});
    res.status(500).json({ hata: 'Sunucu hatasi' });
  }
});

module.exports = router;
