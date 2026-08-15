'use strict';

// Harmony Meet - dosya tabanli kullanici deposu
//
// better-sqlite3 bu makinede derlenemedigi icin veritabani yerine basit bir
// JSON dosyasi kullaniyoruz. Sadece Node cekirdek modulleri (fs, path) gerekir.
// Tum okuma/yazma islemleri senkron; kullanici sayisi kucuk oldugu icin yeterli.

const fs = require('fs');
const path = require('path');

// Veri klasoru ve dosyalari (klasor yoksa olusturulur)
const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DOSYA = path.join(DATA_DIR, 'kullanicilar.json');
const GECICI_DOSYA = path.join(DATA_DIR, 'kullanicilar.json.tmp');

// Dosya yoksa bos liste ile baslat
if (!fs.existsSync(DOSYA)) {
  fs.writeFileSync(DOSYA, '[]', 'utf8');
}

// --- Dahili okuma/yazma ---------------------------------------------------

// Kullanici listesini okur. Dosya bozuksa hata firlatmaz; uyari yazip bos
// liste dondurur, boylece sunucu ayakta kalir.
function listeOku() {
  let icerik;
  try {
    icerik = fs.readFileSync(DOSYA, 'utf8');
  } catch (err) {
    console.warn('[db] Kullanici dosyasi okunamadi, bos liste kullaniliyor:', err.message);
    return [];
  }

  if (!icerik.trim()) return [];

  try {
    const veri = JSON.parse(icerik);
    if (!Array.isArray(veri)) {
      console.warn('[db] Kullanici dosyasi bir dizi degil, bos liste kullaniliyor.');
      return [];
    }
    return veri;
  } catch (err) {
    console.warn('[db] Kullanici dosyasi bozuk (gecersiz JSON), bos liste kullaniliyor:', err.message);
    return [];
  }
}

// ATOMIK yazma: once gecici dosyaya yaz, sonra asil dosyanin uzerine tasi.
// Yazma sirasinda cokme olursa asil dosya bozulmadan kalir.
function listeYaz(liste) {
  fs.writeFileSync(GECICI_DOSYA, JSON.stringify(liste, null, 2), 'utf8');
  fs.renameSync(GECICI_DOSYA, DOSYA);
}

// --- Disari acilan islemler -----------------------------------------------

// E-postaya gore kullanici bulur (buyuk/kucuk harf farki gozetilmez)
function kullaniciBulEmail(email) {
  const aranan = String(email || '').trim().toLowerCase();
  if (!aranan) return null;

  const liste = listeOku();
  return liste.find((k) => String(k.email || '').toLowerCase() === aranan) || null;
}

// Id'ye gore kullanici bulur
function kullaniciBulId(id) {
  const aranan = Number(id);
  if (!Number.isFinite(aranan)) return null;

  const liste = listeOku();
  return liste.find((k) => Number(k.id) === aranan) || null;
}

// Yeni kullanici ekler; olusturulan kaydi dondurur.
// sifre_acik sadece dosyada saklanir, API cevaplarina asla konmaz.
function kullaniciEkle({ email, sifre_hash, sifre_acik }) {
  const liste = listeOku();

  // Yeni id = mevcut en buyuk id + 1
  const enBuyukId = liste.reduce((enBuyuk, k) => {
    const deger = Number(k.id);
    return Number.isFinite(deger) && deger > enBuyuk ? deger : enBuyuk;
  }, 0);

  const kayit = {
    id: enBuyukId + 1,
    email: String(email || '').trim().toLowerCase(),
    sifre_hash: sifre_hash,
    sifre_acik: sifre_acik,
    ad: null,
    foto: null,
    olusturma: new Date().toISOString()
  };

  liste.push(kayit);
  listeYaz(liste);

  return kayit;
}

// Kullanicinin ad ve/veya fotografini gunceller; guncel kaydi dondurur.
// Kullanici yoksa null doner.
function kullaniciGuncelle(id, { ad, foto } = {}) {
  const aranan = Number(id);
  const liste = listeOku();
  const sira = liste.findIndex((k) => Number(k.id) === aranan);

  if (sira === -1) return null;

  // Sadece verilen alanlar degistirilir
  if (ad !== undefined) liste[sira].ad = ad;
  if (foto !== undefined) liste[sira].foto = foto;

  listeYaz(liste);

  return liste[sira];
}

module.exports = {
  kullaniciBulEmail,
  kullaniciBulId,
  kullaniciEkle,
  kullaniciGuncelle
};
